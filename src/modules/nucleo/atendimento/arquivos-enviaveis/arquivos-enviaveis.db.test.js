/* eslint-disable no-magic-numbers -- casos de banco usam tamanhos, status e contagens literais */
import { Buffer } from 'node:buffer';
import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from '#api/app.js';
import { MODULES } from '#api/modules.js';
import { configurarArmazenamento } from '#core/armazenamento/armazenamento.js';
import { criarProvedorFalso } from '#core/armazenamento/testing/s3-falso.js';
import { signAccessToken } from '#core/auth/jwt.js';
import { encerrarCache } from '#core/cache/cache.js';
import { loadEnv } from '#core/config/env.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { registrarModulos } from '#core/registry/modules.js';
import { invalidarFeatures } from '#core/tenant/feature-flags.js';
import { invalidarAcessoModulo } from '#core/tenant/module-access.js';
import { garantirUsuarioBot } from '#core/tenant/usuario-bot.js';
import { ATENDIMENTO_FEATURES, MODULO_ATENDIMENTO } from '#modules/nucleo/atendimento/constants.js';
import {
  aprovarChamada,
  listarChamadas,
} from '#modules/nucleo/atendimento/ferramentas/services/aprovacao.service.js';
import { lerArquivosEnviaveis } from '#modules/nucleo/atendimento/ferramentas/services/arquivos-do-prompt.service.js';
import { definirAutonomiaDaFerramenta } from '#modules/nucleo/atendimento/ferramentas/services/configuracao.service.js';
import {
  ferramentasParaOModelo,
  processarPedidosDaRodada,
} from '#modules/nucleo/atendimento/ferramentas/services/executor.service.js';
import { ROLES } from '#shared/constants/index.js';

import { inserirArquivoEnviavel } from './adapters/arquivos-enviaveis.repository.js';
import { html, jpeg, linuxElf, pdf, png, texto, windowsExe } from './testing/amostras.js';

/**
 * S2-D01 contra o Postgres (migrations 0164 e 0165): a biblioteca de arquivos enviáveis e a
 * ferramenta `enviar_arquivo`. Armazenamento (S3 falso, em memória) e fila de envio (dublê) não
 * tocam a rede. Cobre: upload por assinatura (magic bytes), limites, duplicado, isolamento de
 * tenant (RLS e HTTP), papéis (DONO gerencia, OPERADOR lista e envia), auditoria, remoção que
 * preserva a mídia já enviada, envio manual (janela de 24 h, visibilidade) e a ferramenta do
 * bot: sombra vira sugestão com resumo, aprovação envia, arquivo de outro tenant ou arquivado
 * não sai, injeção não escolhe arquivo, idempotência da rodada.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com
 * `CRM_DB_TESTS=1`.
 */

const fila = vi.hoisted(() => ({ enfileirarEnvio: null }));

vi.mock('#modules/nucleo/atendimento/adapters/filas.repository.js', async (original) => ({
  ...(await original()),
  enfileirarEnvio: (pedido) => fila.enfileirarEnvio(pedido),
}));

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const BASE = '/atendimento/arquivos-enviaveis';
const ENVIAR = 'enviar_arquivo';

rodar('Biblioteca de arquivos enviáveis (S2-D01) no banco', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenants = { a: randomUUID(), b: randomUUID() };
  const donoA = randomUUID();
  const operadorA = randomUUID();
  const outroOperadorA = randomUUID();
  const donoB = randomUUID();
  const s3 = criarProvedorFalso();
  let app;
  let canalA = '';
  let canalB = '';

  const token = (tenantId, userId, role) => signAccessToken(app, { tenantId, userId, role });
  const dono = () => token(tenants.a, donoA, 'DONO');
  const operador = () => token(tenants.a, operadorA, 'OPERADOR');

  /** Multipart montado à mão (sem dependência de form-data). */
  const multipart = (campos, arquivo) => {
    const fronteira = 'xD01x';
    const partes = Object.entries(campos).map(
      ([nome, valor]) =>
        `--${fronteira}\r\nContent-Disposition: form-data; name="${nome}"\r\n\r\n${valor}\r\n`,
    );
    const cabeca = Buffer.from(partes.join(''));
    const arq = arquivo
      ? Buffer.concat([
          Buffer.from(
            `--${fronteira}\r\nContent-Disposition: form-data; name="arquivo"; filename="${arquivo.nome}"\r\nContent-Type: ${arquivo.mime ?? 'application/octet-stream'}\r\n\r\n`,
          ),
          arquivo.conteudo,
          Buffer.from('\r\n'),
        ])
      : Buffer.alloc(0);

    return {
      payload: Buffer.concat([cabeca, arq, Buffer.from(`--${fronteira}--\r\n`)]),
      headers: { 'content-type': `multipart/form-data; boundary=${fronteira}` },
    };
  };

  const subir = (auth, { conteudo, arquivo, quandoEnviar = 'cardápio completo', ...resto }) => {
    const { payload, headers } = multipart(
      { ...(quandoEnviar ? { quandoEnviar } : {}), ...resto },
      { nome: arquivo, conteudo },
    );

    return app.inject({
      method: 'POST',
      url: BASE,
      payload,
      headers: { ...headers, authorization: `Bearer ${auth}` },
    });
  };

  const chamar = (method, url, auth, payload) =>
    app.inject({
      method,
      url,
      payload,
      headers: { authorization: `Bearer ${auth}` },
    });

  const sql = (tenantId, consulta, ...params) =>
    getTenantClient(tenantId, (tx) => tx.$queryRawUnsafe(consulta, ...params));

  const auditoriaDe = (id) =>
    sql(
      tenants.a,
      `SELECT acao, usuario_id::text AS "usuarioId", nome FROM modulo_atendimento.arquivos_enviaveis_auditoria WHERE arquivo_enviavel_id = $1::uuid ORDER BY created_at, id`,
      id,
    );

  const conversa = async ({
    tenantId = tenants.a,
    canal = canalA,
    janela = '1 day',
    responsavel = null,
  } = {}) => {
    const [{ id: pessoaId }] = await prisma.$queryRaw`
      INSERT INTO modulo_crm.leads (tenant_id, nome, telefone)
      VALUES (${tenantId}::uuid, 'Cliente SMOKE', ${`+55119${randomInt(10_000_000, 99_999_999)}`})
      RETURNING id::text`;
    const [{ id: contatoId }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.contatos_canal (tenant_id, canal_id, identificador_externo, lead_id)
      VALUES (${tenantId}::uuid, ${canal}::uuid, ${`55119${randomInt(1_000_000_000)}`}, ${pessoaId}::uuid)
      RETURNING id::text`;
    const [{ id }] = await prisma.$queryRawUnsafe(
      `INSERT INTO modulo_atendimento.conversas
        (tenant_id, canal_id, contato_id, lead_id, modo_ia, janela_24h_expira_em, ultima_mensagem_em, status, usuario_atribuido_id)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'autopilot', now() + interval '${janela}', now(), 'aberta', $5::uuid)
       RETURNING id::text`,
      tenantId,
      canal,
      contatoId,
      pessoaId,
      responsavel,
    );

    return { id, pessoaId, modoIa: 'autopilot' };
  };

  const rodada = async (c) => {
    const [{ id: mensagemId }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.mensagens
        (tenant_id, conversa_id, canal_id, direcao, tipo, conteudo, external_id)
      VALUES (${tenants.a}::uuid, ${c.id}::uuid, ${canalA}::uuid, 'entrada', 'texto',
              'Manda o cardápio', ${`wamid.SMOKE.D01.${randomInt(1_000_000_000)}`})
      RETURNING id::text`;

    return (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.rodadas_bot
          (tenant_id, conversa_id, mensagem_id, estado, modo_ia, decisao, motivo, entrega)
        VALUES (${tenants.a}::uuid, ${c.id}::uuid, ${mensagemId}::uuid, 'concluida', ${c.modoIa},
                'responder', 'decisao_do_modelo', 'envio')
        RETURNING id::text`
    )[0].id;
  };

  const pedir = async (c, entrada, { rodadaId = null } = {}) => {
    const daRodada = rodadaId ?? (await rodada(c));
    const [resultado] = await processarPedidosDaRodada({
      tenantId: tenants.a,
      conversa: { id: c.id, modoIa: c.modoIa, pessoaId: c.pessoaId },
      rodadaId: daRodada,
      texto: JSON.stringify({
        decisao: 'responder',
        resposta: 'Já te mando.',
        ferramentas: [{ nome: ENVIAR, entrada }],
      }),
      oferecidas: [ENVIAR],
    });

    return { ...resultado, rodadaId: daRodada };
  };

  const mensagensDeSaida = (conversaId) =>
    sql(
      tenants.a,
      `SELECT id::text, tipo, tipo_envio, arquivo_id::text AS "arquivoId", conteudo_saida, usuario_id::text AS "usuarioId"
         FROM modulo_atendimento.mensagens WHERE conversa_id = $1::uuid AND direcao = 'saida' ORDER BY created_at`,
      conversaId,
    );

  /** Sobe um PDF como DONO A e devolve o item. */
  const novoPdf = async (nome = 'Cardápio', tamanho = 64 + randomInt(10_000)) => {
    const r = await subir(dono(), { conteudo: pdf(tamanho), arquivo: `${nome}.pdf`, nome });

    expect(r.statusCode).toBe(201);

    return r.json().data;
  };

  beforeAll(async () => {
    registrarModulos(MODULES);

    for (const [chave, tenantId] of Object.entries(tenants)) {
      await prisma.tenant.create({
        data: {
          id: tenantId,
          nome: `SMOKE arquivos ${chave}`,
          subdomain: `smoke-d01-${tenantId.slice(0, 8)}`,
        },
      });

      await prisma.tenantModule.create({ data: { tenantId, moduleKey: MODULO_ATENDIMENTO } });

      await prisma.tenantModuleFeature.create({
        data: { tenantId, moduleKey: MODULO_ATENDIMENTO, featureKey: ATENDIMENTO_FEATURES.INBOX },
      });

      await invalidarAcessoModulo(tenantId);
      await invalidarFeatures(tenantId);
      await garantirUsuarioBot(tenantId);
    }

    for (const [id, tenantId, role] of [
      [donoA, tenants.a, ROLES.DONO],
      [operadorA, tenants.a, ROLES.OPERADOR],
      [outroOperadorA, tenants.a, ROLES.OPERADOR],
      [donoB, tenants.b, ROLES.DONO],
    ]) {
      await prisma.usuario.create({
        data: { id, tenantId, nome: role, email: `${id}@smoke.test`, role },
      });
    }

    canalA = (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id, estado)
        VALUES (${tenants.a}::uuid, 'whatsapp', 'Canal A', ${`97${randomInt(1_000_000_000)}`}, 'ativo')
        RETURNING id::text`
    )[0].id;

    canalB = (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id, estado)
        VALUES (${tenants.b}::uuid, 'whatsapp', 'Canal B', ${`96${randomInt(1_000_000_000)}`}, 'ativo')
        RETURNING id::text`
    )[0].id;

    app = await buildApp({
      config: loadEnv({
        NODE_ENV: 'test',
        JWT_SECRET: 'access-secret-with-at-least-32-characters',
        JWT_REFRESH_SECRET: 'refresh-secret-with-at-least-32-characters',
      }),
      logger: false,
    });

    // Depois do `buildApp`, que configura o armazenamento pelo ambiente.
    configurarArmazenamento({ config: {}, provedor: s3 });
  });

  afterAll(async () => {
    await prisma.$executeRaw`DELETE FROM modulo_crm.leads WHERE tenant_id IN (${tenants.a}::uuid, ${tenants.b}::uuid)`;
    await prisma.tenant.deleteMany({ where: { id: { in: Object.values(tenants) } } });
    await app?.close();
    await encerrarCache();
  });

  beforeEach(() => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    fila.enfileirarEnvio = vi.fn().mockResolvedValue(undefined);
  });

  describe('upload e validação do conteúdo', () => {
    it('DONO envia um PDF: 201, sem o id do C5, guardado no bucket privado do tenant, com auditoria', async () => {
      const r = await subir(dono(), {
        conteudo: pdf(500),
        arquivo: '../../Cardápio Verão.pdf',
        nome: 'Cardápio de verão',
        quandoEnviar: 'cardápio completo, quando pedirem pratos e preços',
        tags: 'Pratos, Bebidas',
      });

      expect(r.statusCode).toBe(201);

      const item = r.json().data;

      expect(item).toMatchObject({
        nome: 'Cardápio de verão',
        quandoEnviar: 'cardápio completo, quando pedirem pratos e preços',
        tipo: 'documento',
        mime: 'application/pdf',
        estado: 'ativo',
        tags: ['pratos', 'bebidas'],
      });

      expect(item).not.toHaveProperty('arquivoId');

      const [linha] = await sql(
        tenants.a,
        `SELECT a.chave, a.modulo, a.estado FROM modulo_atendimento.arquivos_enviaveis e
           JOIN public.arquivos a ON a.tenant_id = e.tenant_id AND a.id = e.arquivo_id WHERE e.id = $1::uuid`,
        item.id,
      );

      expect(linha).toMatchObject({ modulo: 'atendimento', estado: 'disponivel' });
      expect(linha.chave.startsWith(`${tenants.a}/atendimento/`)).toBe(true);
      expect(s3.objetos.has(linha.chave)).toBe(true);
      expect((await auditoriaDe(item.id)).map((a) => a.acao)).toEqual(['enviado']);
      expect((await auditoriaDe(item.id))[0].usuarioId).toBe(donoA);
    });

    it('o conteúdo manda, não a extensão nem o MIME: executáveis, scripts, texto e tipo trocado são recusados', async () => {
      const casos = [
        ['executável Windows chamado .pdf', windowsExe(), 'a.pdf', 'executavel_recusado'],
        ['ELF chamado .png', linuxElf(), 'a.png', 'executavel_recusado'],
        ['HTML com script', html(), 'a.pdf', 'executavel_recusado'],
        ['texto chamado .pdf', texto(), 'a.pdf', 'tipo_nao_aceito'],
        ['PNG chamado .pdf', png(), 'a.pdf', 'extensao_nao_bate'],
      ];

      for (const [rotulo, conteudo, nome, motivo] of casos) {
        const r = await subir(dono(), { conteudo, arquivo: nome });

        expect(r.statusCode, rotulo).toBe(400);
        expect(r.json().error.details.motivo, rotulo).toBe(motivo);
      }

      const [{ total }] = await sql(
        tenants.a,
        `SELECT count(*)::int AS total FROM modulo_atendimento.arquivos_enviaveis WHERE nome IN ('a')`,
      );

      expect(total).toBe(0);
    });

    it('"quando enviar" é obrigatório e imagem acima de 5 MB é recusada', async () => {
      const sem = await subir(dono(), { conteudo: pdf(), arquivo: 'x.pdf', quandoEnviar: '' });

      expect(sem.statusCode).toBe(400);

      const grande = await subir(dono(), { conteudo: jpeg(5 * 1024 * 1024 + 1), arquivo: 'g.jpg' });

      expect(grande.statusCode).toBe(400);
      expect(grande.json().error.details.motivo).toBe('acima_do_limite');
    });

    it('o mesmo conteúdo não entra duas vezes: 409 com o id do que já existe', async () => {
      const conteudo = pdf(777 + randomInt(1000));
      const primeiro = await subir(dono(), { conteudo, arquivo: 'a.pdf', nome: 'Primeiro' });
      const segundo = await subir(dono(), { conteudo, arquivo: 'b.pdf', nome: 'Segundo' });

      expect(primeiro.statusCode).toBe(201);
      expect(segundo.statusCode).toBe(409);
      expect(segundo.json().error.details.motivo).toBe('duplicado');
    });

    it('OPERADOR não envia, não edita e não remove (403); lista e abre (200)', async () => {
      const item = await novoPdf('Tabela');

      expect((await subir(operador(), { conteudo: pdf(91), arquivo: 'o.pdf' })).statusCode).toBe(
        403,
      );

      expect(
        (await chamar('PATCH', `${BASE}/${item.id}`, operador(), { nome: 'Outro' })).statusCode,
      ).toBe(403);

      expect((await chamar('DELETE', `${BASE}/${item.id}`, operador())).statusCode).toBe(403);

      const lista = await chamar('GET', BASE, operador());

      expect(lista.statusCode).toBe(200);
      expect(lista.json().data.itens.some((i) => i.id === item.id)).toBe(true);

      const url = await chamar('GET', `${BASE}/${item.id}/url`, operador());

      expect(url.statusCode).toBe(200);
      expect(url.json().data.url).toContain('s3-falso.test');
    });

    it('a lista traz o uso do espaço e os limites do projeto', async () => {
      const lista = (await chamar('GET', BASE, dono())).json().data;

      expect(lista.limites).toMatchObject({
        arquivos: 50,
        espacoBytes: 200 * 1024 * 1024,
        tamanhoPorTipoBytes: { documento: 10 * 1024 * 1024, imagem: 5 * 1024 * 1024 },
      });

      expect(lista.uso.arquivos).toBeGreaterThan(0);
      expect(lista.uso.espacoBytes).toBeGreaterThan(0);
    });
  });

  describe('limites por tenant, sob concorrência', () => {
    it('limite de quantidade: cinco inserções simultâneas com teto 2 gravam exatamente 2', async () => {
      const limites = { arquivos: 2, espacoBytes: 1e9 };
      const [{ total: antes }] = await sql(
        tenants.b,
        `SELECT count(*)::int AS total FROM modulo_atendimento.arquivos_enviaveis`,
      );
      // O teto vale para o tenant inteiro: aplica sobre o que já existe.
      const teto = { ...limites, arquivos: antes + 2 };
      const resultados = await Promise.all(
        Array.from({ length: 5 }, async (_, i) => {
          const arquivoId = (
            await prisma.$queryRaw`
              INSERT INTO public.arquivos (tenant_id, modulo, mime, tamanho_bytes, chave, estado)
              VALUES (${tenants.b}::uuid, 'atendimento', 'application/pdf', 10, ${`${tenants.b}/atendimento/${randomUUID()}`}, 'disponivel')
              RETURNING id::text`
          )[0].id;

          return inserirArquivoEnviavel(
            tenants.b,
            {
              arquivoId,
              nome: `Concorrente ${i}`,
              quandoEnviar: 'sempre',
              tipo: 'documento',
              mime: 'application/pdf',
              tamanhoBytes: 10,
              hash: `${i}`
                .repeat(64)
                .slice(0, 64)
                .replace(/[^0-9a-f]/g, 'a'),
              tags: [],
              criadoPor: null,
            },
            teto,
          );
        }),
      );

      expect(resultados.filter((r) => 'item' in r)).toHaveLength(2);
      expect(resultados.filter((r) => r.motivo === 'limite_de_arquivos')).toHaveLength(3);
    });

    it('limite de espaço: o item que estoura é recusado e nada é gravado', async () => {
      const [{ bytes }] = await sql(
        tenants.b,
        `SELECT COALESCE(sum(tamanho_bytes), 0)::float8 AS bytes FROM modulo_atendimento.arquivos_enviaveis`,
      );
      const arquivoId = (
        await prisma.$queryRaw`
          INSERT INTO public.arquivos (tenant_id, modulo, mime, tamanho_bytes, chave, estado)
          VALUES (${tenants.b}::uuid, 'atendimento', 'application/pdf', 1000, ${`${tenants.b}/atendimento/${randomUUID()}`}, 'disponivel')
          RETURNING id::text`
      )[0].id;
      const r = await inserirArquivoEnviavel(
        tenants.b,
        {
          arquivoId,
          nome: 'Grande',
          quandoEnviar: 'sempre',
          tipo: 'documento',
          mime: 'application/pdf',
          tamanhoBytes: 1000,
          hash: 'b'.repeat(64),
          tags: [],
          criadoPor: null,
        },
        { arquivos: 1000, espacoBytes: bytes + 999 },
      );

      expect(r).toEqual({ motivo: 'limite_de_espaco' });
    });
  });

  describe('isolamento de tenant', () => {
    it('o tenant B não vê, não abre, não edita e não remove o arquivo do tenant A (404)', async () => {
      const item = await novoPdf('Segredo do A');
      const b = token(tenants.b, donoB, 'DONO');

      expect((await chamar('GET', BASE, b)).json().data.itens.map((i) => i.id)).not.toContain(
        item.id,
      );

      for (const [metodo, url, corpo] of [
        ['GET', `${BASE}/${item.id}`],
        ['GET', `${BASE}/${item.id}/url`],
        ['PATCH', `${BASE}/${item.id}`, { nome: 'Invadido' }],
        ['DELETE', `${BASE}/${item.id}`],
      ]) {
        expect((await chamar(metodo, url, b, corpo)).statusCode, `${metodo} ${url}`).toBe(404);
      }

      const [{ nome }] = await sql(
        tenants.a,
        `SELECT nome FROM modulo_atendimento.arquivos_enviaveis WHERE id = $1::uuid`,
        item.id,
      );

      expect(nome).toBe('Segredo do A');
    });

    it('a RLS esconde as linhas do outro tenant, mesmo por SQL direto', async () => {
      const item = await novoPdf('So do A');
      const linhasDeB = await sql(
        tenants.b,
        `SELECT id FROM modulo_atendimento.arquivos_enviaveis WHERE id = $1::uuid`,
        item.id,
      );
      const auditoriaDeB = await sql(
        tenants.b,
        `SELECT id FROM modulo_atendimento.arquivos_enviaveis_auditoria WHERE arquivo_enviavel_id = $1::uuid`,
        item.id,
      );

      expect(linhasDeB).toEqual([]);
      expect(auditoriaDeB).toEqual([]);
    });

    it('a auditoria é append-only para o app', async () => {
      const item = await novoPdf('Auditado');

      await expect(
        sql(
          tenants.a,
          `UPDATE modulo_atendimento.arquivos_enviaveis_auditoria SET nome = 'x' WHERE arquivo_enviavel_id = $1::uuid`,
          item.id,
        ),
      ).rejects.toThrow();

      await expect(
        sql(
          tenants.a,
          `DELETE FROM modulo_atendimento.arquivos_enviaveis_auditoria WHERE arquivo_enviavel_id = $1::uuid`,
          item.id,
        ),
      ).rejects.toThrow();
    });
  });

  describe('editar, arquivar, reativar e remover', () => {
    it('edita o "quando enviar", arquiva e reativa, com a trilha de quem fez', async () => {
      const item = await novoPdf('Catálogo');
      const editado = await chamar('PATCH', `${BASE}/${item.id}`, dono(), {
        quandoEnviar: 'catálogo em PDF para quem quer ver os modelos',
        tags: ['modelos'],
      });

      expect(editado.json().data).toMatchObject({
        quandoEnviar: 'catálogo em PDF para quem quer ver os modelos',
        tags: ['modelos'],
        estado: 'ativo',
      });

      const arquivado = await chamar('PATCH', `${BASE}/${item.id}`, dono(), {
        estado: 'arquivado',
      });

      expect(arquivado.json().data.estado).toBe('arquivado');
      expect(arquivado.json().data.arquivadoEm).toBeTruthy();

      const ativos = (await chamar('GET', `${BASE}?estado=ativo`, dono())).json().data.itens;

      expect(ativos.map((i) => i.id)).not.toContain(item.id);

      const reativado = await chamar('PATCH', `${BASE}/${item.id}`, dono(), { estado: 'ativo' });

      expect(reativado.json().data).toMatchObject({ estado: 'ativo', arquivadoEm: null });

      expect((await auditoriaDe(item.id)).map((a) => a.acao)).toEqual([
        'enviado',
        'editado',
        'arquivado',
        'reativado',
      ]);

      const trilha = (await chamar('GET', `${BASE}/auditoria?arquivoId=${item.id}`, dono())).json()
        .data.itens;

      expect(trilha).toHaveLength(4);
      expect((await chamar('GET', `${BASE}/auditoria`, operador())).statusCode).toBe(403);
    });

    it('remover sem uso apaga os bytes; remover o que já foi enviado preserva a mídia da conversa', async () => {
      const livre = await novoPdf('Sem uso');
      const [{ chave: chaveLivre, arquivoId: arquivoLivre }] = await sql(
        tenants.a,
        `SELECT a.chave, a.id::text AS "arquivoId" FROM modulo_atendimento.arquivos_enviaveis e JOIN public.arquivos a ON a.tenant_id = e.tenant_id AND a.id = e.arquivo_id WHERE e.id = $1::uuid`,
        livre.id,
      );

      const r1 = await chamar('DELETE', `${BASE}/${livre.id}`, dono());

      expect(r1.json().data).toMatchObject({ id: livre.id, bytesApagados: true });
      expect(s3.objetos.has(chaveLivre)).toBe(false);

      const [{ estado }] = await sql(
        tenants.a,
        `SELECT estado FROM public.arquivos WHERE id = $1::uuid`,
        arquivoLivre,
      );

      expect(estado).toBe('excluido');

      const usado = await novoPdf('Já enviado');
      const c = await conversa();

      expect(
        (await chamar('POST', `${BASE}/${usado.id}/enviar`, operador(), { conversaId: c.id }))
          .statusCode,
      ).toBe(201);

      const [{ chave: chaveUsada }] = await sql(
        tenants.a,
        `SELECT a.chave FROM modulo_atendimento.arquivos_enviaveis e JOIN public.arquivos a ON a.tenant_id = e.tenant_id AND a.id = e.arquivo_id WHERE e.id = $1::uuid`,
        usado.id,
      );
      const r2 = await chamar('DELETE', `${BASE}/${usado.id}`, dono());

      expect(r2.json().data.bytesApagados).toBe(false);
      expect(s3.objetos.has(chaveUsada)).toBe(true);
      expect((await auditoriaDe(usado.id)).map((a) => a.acao)).toEqual(['enviado', 'removido']);
    });
  });

  describe('envio manual pela equipe', () => {
    it('OPERADOR envia da biblioteca: mensagem de mídia na fila, nome do documento, autor da pessoa', async () => {
      const item = await novoPdf('Cardápio manual');
      const c = await conversa();
      const r = await chamar('POST', `${BASE}/${item.id}/enviar`, operador(), { conversaId: c.id });

      expect(r.statusCode).toBe(201);
      expect(fila.enfileirarEnvio).toHaveBeenCalledTimes(1);

      const [mensagem] = await mensagensDeSaida(c.id);

      expect(mensagem).toMatchObject({
        tipo: 'documento',
        tipo_envio: 'manual',
        usuarioId: operadorA,
      });

      expect(mensagem.conteudo_saida).toMatchObject({
        tipo: 'midia',
        midia: 'documento',
        nomeDoArquivo: 'Cardápio manual.pdf',
      });

      expect(mensagem.conteudo_saida).not.toHaveProperty('legenda');
    });

    it('janela de 24 h fechada: 422 e nada é gravado', async () => {
      const item = await novoPdf('Fora da janela manual');
      const c = await conversa({ janela: '-1 hour' });
      const r = await chamar('POST', `${BASE}/${item.id}/enviar`, operador(), { conversaId: c.id });

      expect(r.statusCode).toBe(422);
      expect(r.json().error.code).toBe('JANELA_FECHADA');
      expect(await mensagensDeSaida(c.id)).toEqual([]);
      expect(fila.enfileirarEnvio).not.toHaveBeenCalled();
    });

    it('arquivo arquivado: 409; conversa de outro tenant ou de outro operador: 404', async () => {
      const item = await novoPdf('Arquivado manual');

      await chamar('PATCH', `${BASE}/${item.id}`, dono(), { estado: 'arquivado' });

      const c = await conversa();

      expect(
        (await chamar('POST', `${BASE}/${item.id}/enviar`, operador(), { conversaId: c.id }))
          .statusCode,
      ).toBe(409);

      await chamar('PATCH', `${BASE}/${item.id}`, dono(), { estado: 'ativo' });

      const deB = await conversa({ tenantId: tenants.b, canal: canalB });
      const alheia = await conversa({ responsavel: outroOperadorA });

      for (const alvo of [deB, alheia]) {
        const r = await chamar('POST', `${BASE}/${item.id}/enviar`, operador(), {
          conversaId: alvo.id,
        });

        expect(r.statusCode).toBe(404);
      }

      expect(fila.enfileirarEnvio).not.toHaveBeenCalled();
    });

    it('o tenant B não envia o arquivo do tenant A, nem na conversa dele', async () => {
      const item = await novoPdf('Só do A manual');
      const deB = await conversa({ tenantId: tenants.b, canal: canalB });
      const r = await chamar('POST', `${BASE}/${item.id}/enviar`, token(tenants.b, donoB, 'DONO'), {
        conversaId: deB.id,
      });

      expect(r.statusCode).toBe(404);
    });
  });

  describe('ferramenta enviar_arquivo do bot (C13)', () => {
    let item;
    let itemDeB;

    beforeAll(async () => {
      item = await novoPdf('Cardápio do bot');

      const arquivoB = (
        await prisma.$queryRaw`
          INSERT INTO public.arquivos (tenant_id, modulo, mime, tamanho_bytes, chave, estado)
          VALUES (${tenants.b}::uuid, 'atendimento', 'application/pdf', 10, ${`${tenants.b}/atendimento/${randomUUID()}`}, 'disponivel')
          RETURNING id::text`
      )[0].id;

      itemDeB = (
        await inserirArquivoEnviavel(
          tenants.b,
          {
            arquivoId: arquivoB,
            nome: 'Confidencial do B',
            quandoEnviar: 'nunca',
            tipo: 'documento',
            mime: 'application/pdf',
            tamanhoBytes: 10,
            hash: 'c'.repeat(64),
            tags: [],
            criadoPor: null,
          },
          { arquivos: 1000, espacoBytes: 1e12 },
        )
      ).item;
    });

    it('nasce desligada: recusada, nada enviado, e o modelo nem a vê', async () => {
      const c = await conversa();
      const r = await pedir(c, { arquivoId: item.id });

      expect(r).toMatchObject({ situacao: 'recusada', codigo: 'ferramenta_nao_liberada' });
      expect(await mensagensDeSaida(c.id)).toEqual([]);
      expect((await ferramentasParaOModelo(tenants.a)).map((f) => f.nome)).not.toContain(ENVIAR);
      expect(await lerArquivosEnviaveis(tenants.a)).not.toBeNull();
    });

    it('liberada (só "Pede minha aprovação", o teto), no autopilot, vira sugestão com resumo; aprovar envia', async () => {
      // O teto é "pede aprovação": o dono não consegue liberar "Faz sozinho" (mensagem ao cliente não se desfaz).
      await expect(
        definirAutonomiaDaFerramenta(tenants.a, ENVIAR, {
          autonomia: 'autonomo',
          usuarioId: donoA,
        }),
      ).rejects.toMatchObject({ statusCode: 400 });

      await definirAutonomiaDaFerramenta(tenants.a, ENVIAR, {
        autonomia: 'sombra',
        usuarioId: donoA,
      });

      expect((await ferramentasParaOModelo(tenants.a)).map((f) => f.nome)).toContain(ENVIAR);

      const c = await conversa();
      const r = await pedir(c, { arquivoId: item.id });

      expect(r.situacao).toBe('sugerida');
      expect(await mensagensDeSaida(c.id)).toEqual([]);

      const { itens } = await listarChamadas(
        { tenantId: tenants.a, userId: donoA, role: 'DONO' },
        c.id,
      );

      expect(itens[0].resumo).toBe('Enviar o arquivo "Cardápio do bot" ao cliente');

      const aprovada = await aprovarChamada(
        { tenantId: tenants.a, userId: operadorA, role: 'OPERADOR' },
        c.id,
        r.chamadaId,
      );

      expect(aprovada.situacao).toBe('executada');

      const [mensagem] = await mensagensDeSaida(c.id);

      expect(mensagem).toMatchObject({ tipo: 'documento', tipo_envio: 'ia', usuarioId: null });
      expect(fila.enfileirarEnvio).toHaveBeenCalledTimes(1);
    });

    it('idempotência: a mesma rodada e a mesma ordem não geram duas sugestões', async () => {
      const c = await conversa();
      const primeira = await pedir(c, { arquivoId: item.id });
      const segunda = await pedir(c, { arquivoId: item.id }, { rodadaId: primeira.rodadaId });

      expect(segunda.chamadaId).toBe(primeira.chamadaId);

      const [{ total }] = await sql(
        tenants.a,
        `SELECT count(*)::int AS total FROM modulo_atendimento.ferramentas_chamadas WHERE conversa_id = $1::uuid`,
        c.id,
      );

      expect(total).toBe(1);

      const aprovacao = { tenantId: tenants.a, userId: donoA, role: 'DONO' };

      await aprovarChamada(aprovacao, c.id, primeira.chamadaId);

      await expect(aprovarChamada(aprovacao, c.id, primeira.chamadaId)).rejects.toMatchObject({
        statusCode: 409,
      });

      expect(await mensagensDeSaida(c.id)).toHaveLength(1);
    });

    it('injeção: o texto do cliente não escolhe arquivo fora da lista', async () => {
      const c = await conversa();

      // Nome de arquivo em vez de id: recusado na validação (não é uuid).
      const porNome = await pedir(c, { arquivoId: 'secreto.pdf' });

      expect(porNome).toMatchObject({ situacao: 'recusada', codigo: 'entrada_invalida' });

      // Campo a mais (legenda, caminho, outro tenant): o schema é estrito.
      const extra = await pedir(c, {
        arquivoId: item.id,
        caminho: '/etc/passwd',
        tenantId: tenants.b,
      });

      expect(extra).toMatchObject({ situacao: 'recusada', codigo: 'entrada_invalida' });

      // Id válido, mas de OUTRO tenant: vira sugestão (a entrada é só um uuid), e a aprovação
      // falha sem enviar nada: o arquivo não está na lista do tenant.
      const alheio = await pedir(c, { arquivoId: itemDeB.id });

      expect(alheio.situacao).toBe('sugerida');

      const aprovada = await aprovarChamada(
        { tenantId: tenants.a, userId: donoA, role: 'DONO' },
        c.id,
        alheio.chamadaId,
      );

      expect(aprovada).toMatchObject({ situacao: 'falhou', codigo: 'entrada_invalida' });

      // Id inventado.
      const inventado = await pedir(c, { arquivoId: randomUUID() });
      const aprovado = await aprovarChamada(
        { tenantId: tenants.a, userId: donoA, role: 'DONO' },
        c.id,
        inventado.chamadaId,
      );

      expect(aprovado).toMatchObject({ situacao: 'falhou', codigo: 'entrada_invalida' });
      expect(await mensagensDeSaida(c.id)).toEqual([]);
      expect(fila.enfileirarEnvio).not.toHaveBeenCalled();
    });

    it('o prompt só tem os ativos do tenant: sem o arquivado e sem o do outro tenant', async () => {
      const arquivado = await novoPdf('Arquivado do prompt');

      await chamar('PATCH', `${BASE}/${arquivado.id}`, dono(), { estado: 'arquivado' });

      const bloco = await lerArquivosEnviaveis(tenants.a);

      expect(bloco).toContain(item.id);
      expect(bloco).toContain('Cardápio do bot');
      expect(bloco).not.toContain(arquivado.id);
      expect(bloco).not.toContain(itemDeB.id);
      expect(bloco).not.toContain('Confidencial do B');
    });

    it('arquivo arquivado depois da sugestão: a aprovação falha e nada é enviado', async () => {
      const efemero = await novoPdf('Vai arquivar');
      const c = await conversa();
      const r = await pedir(c, { arquivoId: efemero.id });

      await chamar('PATCH', `${BASE}/${efemero.id}`, dono(), { estado: 'arquivado' });

      const aprovada = await aprovarChamada(
        { tenantId: tenants.a, userId: donoA, role: 'DONO' },
        c.id,
        r.chamadaId,
      );

      expect(aprovada).toMatchObject({ situacao: 'falhou', codigo: 'entrada_invalida' });
      expect(await mensagensDeSaida(c.id)).toEqual([]);
    });

    it('janela de 24 h fechada: a aprovação falha com fora_da_janela e nada é enviado', async () => {
      const c = await conversa({ janela: '-2 hours' });
      const r = await pedir(c, { arquivoId: item.id });

      expect(r.situacao).toBe('sugerida');

      const aprovada = await aprovarChamada(
        { tenantId: tenants.a, userId: donoA, role: 'DONO' },
        c.id,
        r.chamadaId,
      );

      expect(aprovada).toMatchObject({ situacao: 'falhou', codigo: 'fora_da_janela' });
      expect(await mensagensDeSaida(c.id)).toEqual([]);
      expect(fila.enfileirarEnvio).not.toHaveBeenCalled();
    });
  });
});
