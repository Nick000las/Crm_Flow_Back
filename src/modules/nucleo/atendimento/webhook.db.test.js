import { Buffer } from 'node:buffer';
import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from '#api/app.js';
import { MODULES } from '#api/modules.js';
import { configurarArmazenamento } from '#core/armazenamento/armazenamento.js';
import { ESTADOS_DO_ARQUIVO, MOTIVOS_DE_INDISPONIVEL } from '#core/armazenamento/constants.js';
import { amostra } from '#core/armazenamento/testing/amostras.js';
import { criarProvedorFalso } from '#core/armazenamento/testing/s3-falso.js';
import { encerrarCache } from '#core/cache/cache.js';
import { loadEnv } from '#core/config/env.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { obterApiPublica, registrarModulos } from '#core/registry/modules.js';
import { invalidarFeatures } from '#core/tenant/feature-flags.js';
import { TenantManagement } from '#core/tenant/management.js';
import { invalidarAcessoModulo } from '#core/tenant/module-access.js';
import { buscarUsuarioBot } from '#core/tenant/usuario-bot.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import {
  assinar,
  carregarFixture,
  ID_DA_SAIDA,
  PHONE_NUMBER_ID,
  valueDaFixture,
  WA_ID,
} from './__fixtures__/index.js';
import {
  ATENDIMENTO_FEATURES,
  DEPENDENCIAS_DO_CRM,
  ERROS_DA_MENSAGEM,
  ESTADOS_DO_CANAL,
  JANELA_DE_SERVICO_MS,
  MODULO_ATENDIMENTO,
  MS_POR_SEGUNDO,
  STATUS_DE_ENTREGA,
} from './constants.js';
import { cifrarTokenDoCanal } from './services/canal-token.service.js';
import { processarEntrada } from './services/entrada.service.js';
import { baixarMidia } from './services/midia.service.js';

/**
 * Testes de aceite do B6 (C8) contra o Postgres: o webhook do WhatsApp da
 * borda (assinatura) ao banco (mensagens, conversas, status, pessoa do CRM,
 * opt-out e mídia). Chama `processarEntrada` e `baixarMidia` direto (sem
 * Redis); a rota usa `inject` com a fila mockada. O fetch da Graph API é
 * falso e o armazenamento usa o S3 falso do B5.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda
 * com `CRM_DB_TESTS=1`. Exige as migrations 0070 a 0072.
 */

const filas = vi.hoisted(() => ({
  enfileirarEntradas: vi.fn(),
  enfileirarMidia: vi.fn(),
  enfileirarLeituraDeImagem: vi.fn(),
  encerrarFilas: vi.fn(),
}));

vi.mock('./adapters/filas.repository.js', () => filas);

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const SEGREDO = 'segredo-do-app-de-teste';
const ROTA = '/webhooks/atendimento/whatsapp';
const GRAPH_URL = 'https://graph.teste.invalid/v23.0';
const URL_DA_MIDIA = 'https://midia.teste.invalid/arquivo';
const TOKEN_DO_CANAL = 'EAAG-token-de-teste-do-canal-0001';
const TAMANHO_DA_CHAVE = 32;
const BYTE_DA_CHAVE = 5;
const CHAVE_DE_TESTE = Buffer.alloc(TAMANHO_DA_CHAVE, BYTE_DA_CHAVE).toString('base64');
const LIMITE_ALEATORIO = 1_000_000_000;
const REQUISICOES_DO_PICO = 200;
const LIMITE_DO_PICO_MS = 15_000;
const UMA = 1;
const DUAS = 2;
const NENHUMA = 0;
const PRIMEIRA_PESSOA = 1_000;
const TAMANHO_DO_NUMERO_LOCAL = 5;
const TAMANHO_DA_MIDIA_EM_BYTES = 40;

rodar('Webhook do WhatsApp (B6) no banco (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const { Response } = globalThis;
  const provedor = criarProvedorFalso();
  const numeros = {
    principal: `98${randomInt(LIMITE_ALEATORIO)}1`,
    outro: `98${randomInt(LIMITE_ALEATORIO)}2`,
    descarte: `98${randomInt(LIMITE_ALEATORIO)}3`,
    crm: `98${randomInt(LIMITE_ALEATORIO)}4`,
    midia: `98${randomInt(LIMITE_ALEATORIO)}5`,
    semBot: `98${randomInt(LIMITE_ALEATORIO)}7`,
    desconhecido: `98${randomInt(LIMITE_ALEATORIO)}6`,
  };
  const tenants = {
    principal: randomUUID(),
    outro: randomUUID(),
    descarte: randomUUID(),
    crm: randomUUID(),
    midia: randomUUID(),
    semBot: randomUUID(),
  };
  const todosOsTenants = Object.values(tenants);
  const canais = {};
  const leadsCriados = [];
  let app;
  let sequencia = 0;
  let pessoaSeguinte = PRIMEIRA_PESSOA;
  /** Um número de pessoa que nenhum outro teste usou. */
  const novaPessoa = () => (pessoaSeguinte += UMA);

  const FLAGS = {
    canal: ATENDIMENTO_FEATURES.CANAL_WHATSAPP,
    midia: ATENDIMENTO_FEATURES.MIDIA,
    assistente: DEPENDENCIAS_DO_CRM.FEATURE_ASSISTENTE,
  };

  /**
   * O `value` de uma fixture, com o número do canal, o contato e os ids da
   * Meta trocados (cada teste usa ids novos).
   *
   * @param {string} nome
   * @param {{ numero: string, waId?: string, sufixo?: string }} opcoes
   */
  function montar(nome, { numero, waId = WA_ID, sufixo = `T${(sequencia += UMA)}` }) {
    const texto = JSON.stringify(valueDaFixture(nome))
      .replaceAll(PHONE_NUMBER_ID, numero)
      .replaceAll(WA_ID, waId)
      .replaceAll('FICTICIO', sufixo);

    return JSON.parse(texto);
  }

  /** O `wa_id` e o telefone nacional da pessoa de número `n` (formato brasileiro válido). */
  const telefoneDe = (n) => `119111${String(n).padStart(TAMANHO_DO_NUMERO_LOCAL, '0')}`;
  const waIdDe = (n) => `55${telefoneDe(n)}`;
  const contatos = new Map();
  /** Um contato novo por nome, sempre o mesmo dentro do teste que o nomeia. */
  const contatoDe = (nome) => {
    if (!contatos.has(nome)) {
      contatos.set(nome, waIdDe(novaPessoa()));
    }

    return contatos.get(nome);
  };

  /** @param {string} tenantId @param {string} sql @param {...unknown} params */
  const consultar = (tenantId, sql, ...params) =>
    getTenantClient(tenantId, (tx) => tx.$queryRawUnsafe(sql, ...params));

  /** @param {string} tenantId @param {string} tabela */
  const contar = async (tenantId, tabela) =>
    Number(
      (
        await consultar(tenantId, `SELECT count(*)::int AS total FROM modulo_atendimento.${tabela}`)
      )[0].total,
    );

  /** Mensagens de todos os tenants de teste: o que "nada gravado" confere. */
  const totalGravado = async () => {
    const totais = await Promise.all(
      todosOsTenants.flatMap((tenantId) => [
        contar(tenantId, 'mensagens'),
        contar(tenantId, 'contatos_canal'),
        contar(tenantId, 'conversas'),
      ]),
    );

    return totais.reduce((soma, total) => soma + total, NENHUMA);
  };

  /** @param {string} tenantId @param {string} externalId */
  const mensagemPorId = async (tenantId, externalId) =>
    (
      await consultar(
        tenantId,
        `SELECT m.id::text, m.direcao, m.tipo, m.tipo_externo, m.conteudo, m.status_entrega,
                m.erro_codigo, m.arquivo_id::text AS "arquivoId", m.conversa_id::text AS "conversaId",
                m.created_at
         FROM modulo_atendimento.mensagens m WHERE m.external_id = $1`,
        externalId,
      )
    )[0];

  /** @param {string} tenantId @param {string} waId */
  const contatoPorWaId = async (tenantId, waId) =>
    (
      await consultar(
        tenantId,
        `SELECT id::text, lead_id::text AS "leadId", nome_perfil AS "nomePerfil"
         FROM modulo_atendimento.contatos_canal WHERE identificador_externo = $1`,
        waId,
      )
    )[0];

  /** @param {string} tenantId @param {string} contatoId */
  const conversasDoContato = (tenantId, contatoId) =>
    consultar(
      tenantId,
      `SELECT id::text, status, lead_id::text AS "leadId", ultima_mensagem_em, janela_24h_expira_em
       FROM modulo_atendimento.conversas WHERE contato_id = $1::uuid ORDER BY created_at`,
      contatoId,
    );

  /** @param {string} tenantId @param {string[]} flags */
  async function definirFlags(tenantId, flags) {
    await prisma.tenantModuleFeature.deleteMany({ where: { tenantId } });

    await prisma.tenantModuleFeature.createMany({
      data: flags.map((featureKey) => ({
        tenantId,
        moduleKey: featureKey.split('.')[0],
        featureKey,
      })),
    });

    await invalidarFeatures(tenantId);
  }

  /** @param {string} tenantId @param {string} moduleKey @param {boolean} ativo */
  async function definirModulo(tenantId, moduleKey, ativo) {
    await prisma.tenantModule.updateMany({
      where: { tenantId, moduleKey },
      data: { disabledAt: ativo ? null : new Date() },
    });

    await invalidarAcessoModulo(tenantId);
  }

  /** @param {string} tenantId @param {string} numero @param {string} [token] */
  const criarCanal = async (tenantId, numero, token) =>
    (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.canais
          (tenant_id, tipo, nome, phone_number_id, estado, token_cifrado)
        VALUES (${tenantId}::uuid, 'whatsapp', 'Canal de teste', ${numero}, 'ativo',
                ${token ? cifrarTokenDoCanal(token) : null})
        RETURNING id::text
      `
    )[0].id;

  /** Pessoa do CRM com o telefone de número `n`. @param {string} tenantId @param {number} n */
  async function criarPessoa(tenantId, n) {
    const id = (
      await prisma.$queryRaw`
        INSERT INTO modulo_crm.leads (tenant_id, nome, telefone)
        VALUES (${tenantId}::uuid, 'Pessoa de teste', ${telefoneDe(n)})
        RETURNING id::text
      `
    )[0].id;

    leadsCriados.push(id);

    return id;
  }

  /** @param {string} leadId */
  const optOutDa = async (leadId) =>
    (
      await prisma.$queryRaw`
        SELECT marketing_opt_out_at AS "optOut" FROM modulo_crm.leads WHERE id = ${leadId}::uuid
      `
    )[0].optOut;

  /** Mensagem de saída para o status de entrega agir sobre ela. */
  async function criarSaida(tenantId, canalId, conversaId, externalId) {
    await getTenantClient(
      tenantId,
      (tx) => tx.$executeRaw`
        INSERT INTO modulo_atendimento.mensagens
          (tenant_id, conversa_id, canal_id, direcao, tipo, conteudo, external_id)
        VALUES (${tenantId}::uuid, ${conversaId}::uuid, ${canalId}::uuid, 'saida', 'texto', 'oi', ${externalId})
      `,
    );
  }

  const respostaJson = (corpo) =>
    new Response(JSON.stringify(corpo), {
      status: HTTP_STATUS.OK,
      headers: { 'content-type': 'application/json' },
    });
  const respostaDoArquivo = (mime = 'image/jpeg') =>
    new Response(amostra(mime), {
      status: HTTP_STATUS.OK,
      headers: { 'content-length': String(TAMANHO_DA_MIDIA_EM_BYTES) },
    });

  /** Graph falsa: metadados na primeira chamada, arquivo na segunda. */
  function graphQueEntrega({ mime = 'image/jpeg' } = {}) {
    const falso = vi.fn(async (url) =>
      String(url).startsWith(GRAPH_URL)
        ? respostaJson({ url: URL_DA_MIDIA, mime_type: mime, file_size: TAMANHO_DA_MIDIA_EM_BYTES })
        : respostaDoArquivo(mime),
    );

    vi.stubGlobal('fetch', falso);

    return falso;
  }

  const jobDeMidia = () => filas.enfileirarMidia.mock.calls.at(-1)[0];
  const baixar = (job, opcoes = {}) => baixarMidia(job, { graphUrl: GRAPH_URL, ...opcoes });

  /** @param {string} tenantId @param {string} arquivoId */
  const arquivoPorId = async (tenantId, arquivoId) =>
    (
      await prisma.$queryRaw`
        SELECT estado, motivo, modulo FROM public.arquivos
        WHERE tenant_id = ${tenantId}::uuid AND id = ${arquivoId}::uuid
      `
    )[0];

  beforeAll(async () => {
    vi.stubEnv('CANAL_TOKEN_KEY', CHAVE_DE_TESTE);
    registrarModulos(MODULES);

    for (const [chave, tenantId] of Object.entries(tenants)) {
      await prisma.tenant.create({
        data: {
          id: tenantId,
          nome: `SMOKE webhook ${chave}`,
          subdomain: `smoke-wh-${tenantId.slice(0, TAMANHO_SUFIXO)}`,
        },
      });

      await prisma.tenantModule.create({ data: { tenantId, moduleKey: MODULO_ATENDIMENTO } });
      await invalidarAcessoModulo(tenantId);
    }

    for (const chave of ['principal', 'outro', 'descarte']) {
      await definirFlags(tenants[chave], [FLAGS.canal]);
    }

    await definirFlags(tenants.midia, [FLAGS.canal, FLAGS.midia]);
    canais.principal = await criarCanal(tenants.principal, numeros.principal);
    canais.outro = await criarCanal(tenants.outro, numeros.outro);
    canais.descarte = await criarCanal(tenants.descarte, numeros.descarte);
    canais.midia = await criarCanal(tenants.midia, numeros.midia, TOKEN_DO_CANAL);

    // CRM com o Assistente: o bot nasce pela ligação da flag, como em produção.
    await prisma.tenantModule.create({
      data: { tenantId: tenants.crm, moduleKey: DEPENDENCIAS_DO_CRM.MODULO },
    });

    await invalidarAcessoModulo(tenants.crm);
    await TenantManagement.atualizarFeaturesTenant(tenants.crm, [FLAGS.canal, FLAGS.assistente]);

    // O CRM precisa do que o `reconciliar` cria (funis, listas) para gravar o opt-out.
    for (const modulo of MODULES.filter((item) => typeof item.reconciliar === 'function')) {
      await modulo.reconciliar?.(tenants.crm);
    }

    canais.crm = await criarCanal(tenants.crm, numeros.crm);

    // CRM sem o Assistente: o bot não existe, então a entrada não cria pessoa.
    await prisma.tenantModule.create({
      data: { tenantId: tenants.semBot, moduleKey: DEPENDENCIAS_DO_CRM.MODULO },
    });

    await invalidarAcessoModulo(tenants.semBot);
    await definirFlags(tenants.semBot, [FLAGS.canal]);
    canais.semBot = await criarCanal(tenants.semBot, numeros.semBot);

    app = await buildApp({
      config: loadEnv({
        NODE_ENV: 'test',
        JWT_SECRET: 'access-secret-with-at-least-32-characters',
        JWT_REFRESH_SECRET: 'refresh-secret-with-at-least-32-characters',
        WHATSAPP_APP_SECRET: SEGREDO,
        WHATSAPP_VERIFY_TOKEN: 'token-de-verificacao-de-teste',
      }),
      logger: false,
    });
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();

    // Os leads do CRM têm FK composta com o tenant: saem antes dele.
    if (leadsCriados.length > NENHUMA) {
      await prisma.$executeRaw`DELETE FROM modulo_crm.leads WHERE tenant_id = ${tenants.crm}::uuid`;
    }

    await prisma.tenant.deleteMany({ where: { id: { in: todosOsTenants } } });

    const restantes = await prisma.tenant.count({ where: { id: { in: todosOsTenants } } });

    await app?.close();
    await encerrarCache();
    expect(restantes).toBe(NENHUMA);
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    filas.enfileirarEntradas.mockResolvedValue(undefined);
    filas.enfileirarMidia.mockResolvedValue(undefined);
    configurarArmazenamento({ config: {}, provedor });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  describe('C8-1: assinatura', () => {
    it('inválida ou ausente → 401, nada enfileirado nem gravado', async () => {
      const antes = await totalGravado();
      const { corpo } = carregarFixture('texto');
      const tentativas = [
        {},
        { 'x-hub-signature-256': assinar(corpo, 'outro-segredo') },
        { 'x-hub-signature-256': 'sha256=zzzz' },
        { 'x-hub-signature-256': assinar(Buffer.from('{}'), SEGREDO) },
      ];

      for (const cabecalhos of tentativas) {
        const resposta = await app.inject({
          method: 'POST',
          url: ROTA,
          headers: { 'content-type': 'application/json', ...cabecalhos },
          payload: corpo,
        });

        expect(resposta.statusCode).toBe(HTTP_STATUS.UNAUTHORIZED);
      }

      expect(filas.enfileirarEntradas).not.toHaveBeenCalled();
      expect(await totalGravado()).toBe(antes);
    });
  });

  describe('C8-2: idempotência e status', () => {
    it('o mesmo payload processado duas vezes grava uma mensagem só', async () => {
      const value = montar('texto', {
        numero: numeros.principal,
        waId: contatoDe('c1'),
        sufixo: 'IDEM',
      });

      expect(await processarEntrada(value)).toMatchObject({ gravadas: UMA, repetidas: NENHUMA });
      expect(await processarEntrada(value)).toMatchObject({ gravadas: NENHUMA, repetidas: UMA });

      const total = await consultar(
        tenants.principal,
        `SELECT count(*)::int AS total FROM modulo_atendimento.mensagens WHERE external_id = $1`,
        value.messages[0].id,
      );

      expect(total[0].total).toBe(UMA);

      const contato = await contatoPorWaId(tenants.principal, contatoDe('c1'));

      expect(await conversasDoContato(tenants.principal, contato.id)).toHaveLength(UMA);
    });

    it('status fora de ordem (lido antes de entregue) termina lido, sem regredir', async () => {
      const sufixo = 'STATUS';
      const entrada = montar('texto', { numero: numeros.principal, waId: contatoDe('c2'), sufixo });

      await processarEntrada(entrada);

      const recebida = await mensagemPorId(tenants.principal, entrada.messages[0].id);
      const idDaSaida = ID_DA_SAIDA.replaceAll('FICTICIO', sufixo);

      await criarSaida(tenants.principal, canais.principal, recebida.conversaId, idDaSaida);

      const aplicar = (nome) =>
        processarEntrada(
          montar(nome, { numero: numeros.principal, waId: contatoDe('c2'), sufixo }),
        );

      expect(await aplicar('status-read')).toMatchObject({ statusAtualizados: UMA });
      expect(await aplicar('status-delivered')).toMatchObject({ statusAtualizados: NENHUMA });
      expect(await aplicar('status-sent')).toMatchObject({ statusAtualizados: NENHUMA });

      expect((await mensagemPorId(tenants.principal, idDaSaida)).status_entrega).toBe(
        STATUS_DE_ENTREGA.LIDO,
      );
    });

    it('a ordem normal (enviado, entregue, lido) chega a lido', async () => {
      const sufixo = 'ORDEM';
      const entrada = montar('texto', { numero: numeros.principal, waId: contatoDe('c3'), sufixo });

      await processarEntrada(entrada);

      const recebida = await mensagemPorId(tenants.principal, entrada.messages[0].id);
      const idDaSaida = ID_DA_SAIDA.replaceAll('FICTICIO', sufixo);

      await criarSaida(tenants.principal, canais.principal, recebida.conversaId, idDaSaida);

      for (const nome of ['status-sent', 'status-delivered', 'status-read']) {
        await processarEntrada(
          montar(nome, { numero: numeros.principal, waId: contatoDe('c3'), sufixo }),
        );
      }

      expect((await mensagemPorId(tenants.principal, idDaSaida)).status_entrega).toBe(
        STATUS_DE_ENTREGA.LIDO,
      );
    });

    it('status de mensagem desconhecida não grava nada', async () => {
      const antes = await totalGravado();
      const relatorio = await processarEntrada(
        montar('status-read', { numero: numeros.principal, sufixo: 'NAOEXISTE' }),
      );

      expect(relatorio.statusAtualizados).toBe(NENHUMA);
      expect(await totalGravado()).toBe(antes);
    });

    it('status com o id de uma mensagem recebida não muda a mensagem recebida', async () => {
      const sufixo = 'ENTRADA';
      const entrada = montar('texto', { numero: numeros.principal, waId: contatoDe('c4'), sufixo });

      await processarEntrada(entrada);

      const idDaEntrada = entrada.messages[0].id;
      const status = montar('status-read', { numero: numeros.principal, sufixo });

      status.statuses[0].id = idDaEntrada;

      expect(await processarEntrada(status)).toMatchObject({ statusAtualizados: NENHUMA });

      expect((await mensagemPorId(tenants.principal, idDaEntrada)).status_entrega).toBe(
        STATUS_DE_ENTREGA.ENVIADO,
      );
    });
  });

  describe('C8-3: o que é descartado', () => {
    it('phone_number_id desconhecido: descartado, nada gravado em nenhum tenant', async () => {
      const antes = await totalGravado();
      const relatorio = await processarEntrada(
        montar('texto', { numero: numeros.desconhecido, sufixo: 'DESC1' }),
      );

      expect(relatorio).toEqual({ descartado: 'numero_desconhecido' });
      expect(await totalGravado()).toBe(antes);
    });

    it('canal inativo, módulo inativo e flag desligada: descartado e nada gravado', async () => {
      const antes = await totalGravado();
      const value = (sufixo) => montar('texto', { numero: numeros.descarte, sufixo });

      await prisma.$executeRaw`
        UPDATE modulo_atendimento.canais SET estado = ${ESTADOS_DO_CANAL.INATIVO}
        WHERE id = ${canais.descarte}::uuid
      `;

      expect(await processarEntrada(value('DESC2'))).toEqual({ descartado: 'canal_inativo' });

      await prisma.$executeRaw`
        UPDATE modulo_atendimento.canais SET estado = ${ESTADOS_DO_CANAL.ATIVO}
        WHERE id = ${canais.descarte}::uuid
      `;

      await definirModulo(tenants.descarte, MODULO_ATENDIMENTO, false);
      expect(await processarEntrada(value('DESC3'))).toEqual({ descartado: 'modulo_inativo' });
      await definirModulo(tenants.descarte, MODULO_ATENDIMENTO, true);

      await definirFlags(tenants.descarte, []);

      expect(await processarEntrada(value('DESC4'))).toEqual({
        descartado: 'flag_canal_whatsapp_desligada',
      });

      await definirFlags(tenants.descarte, [FLAGS.canal]);

      expect(await totalGravado()).toBe(antes);
      // Com tudo de volta, o mesmo número grava.
      expect(await processarEntrada(value('DESC5'))).toMatchObject({ gravadas: UMA });
    });
  });

  describe('C8-4: pico', () => {
    it('200 POSTs assinados em paralelo respondem 200, rápido, e só enfileiram', async () => {
      const antes = await totalGravado();
      const { corpo } = carregarFixture('texto');
      const cabecalhos = {
        'content-type': 'application/json',
        'x-hub-signature-256': assinar(corpo, SEGREDO),
      };
      const inicio = Date.now();
      const respostas = await Promise.all(
        Array.from({ length: REQUISICOES_DO_PICO }, () =>
          app.inject({ method: 'POST', url: ROTA, headers: cabecalhos, payload: corpo }),
        ),
      );
      const duracao = Date.now() - inicio;

      expect(respostas.every((resposta) => resposta.statusCode === HTTP_STATUS.OK)).toBe(true);
      expect(filas.enfileirarEntradas).toHaveBeenCalledTimes(REQUISICOES_DO_PICO);
      expect(duracao).toBeLessThan(LIMITE_DO_PICO_MS);
      expect(await totalGravado()).toBe(antes);
    });
  });

  describe('mensagens e conversas', () => {
    it('a mensagem de teste aparece com contato e conversa; a segunda entra na mesma; resolvida abre outra', async () => {
      const waId = contatoDe('c5');
      const primeira = montar('texto', { numero: numeros.principal, waId, sufixo: 'CONV1' });

      await processarEntrada(primeira);

      const gravada = await mensagemPorId(tenants.principal, primeira.messages[0].id);

      expect(gravada).toMatchObject({
        direcao: 'entrada',
        tipo: 'texto',
        tipo_externo: 'text',
        conteudo: 'Olá, quero saber o preço',
      });

      const contato = await contatoPorWaId(tenants.principal, waId);

      expect(contato.nomePerfil).toBe('Cliente Fictício');

      const [conversa] = await conversasDoContato(tenants.principal, contato.id);

      expect(conversa).toMatchObject({ id: gravada.conversaId, status: 'aberta' });

      const horario = Number(primeira.messages[0].timestamp) * MS_POR_SEGUNDO;

      expect(new Date(conversa.ultima_mensagem_em).getTime()).toBe(horario);

      expect(new Date(conversa.janela_24h_expira_em).getTime()).toBe(
        horario + JANELA_DE_SERVICO_MS,
      );

      const segunda = montar('texto', { numero: numeros.principal, waId, sufixo: 'CONV2' });

      await processarEntrada(segunda);

      expect((await mensagemPorId(tenants.principal, segunda.messages[0].id)).conversaId).toBe(
        conversa.id,
      );

      await consultar(
        tenants.principal,
        `UPDATE modulo_atendimento.conversas SET status = 'resolvida' WHERE id = $1::uuid`,
        conversa.id,
      );

      const terceira = montar('texto', { numero: numeros.principal, waId, sufixo: 'CONV3' });

      await processarEntrada(terceira);

      const conversas = await conversasDoContato(tenants.principal, contato.id);

      expect(conversas).toHaveLength(DUAS);
      expect(conversas[1].status).toBe('aberta');

      expect((await mensagemPorId(tenants.principal, terceira.messages[0].id)).conversaId).toBe(
        conversas[1].id,
      );
    });

    it('mensagem mais antiga que a última não faz a conversa voltar no tempo', async () => {
      const waId = contatoDe('c6');
      const nova = montar('texto', { numero: numeros.principal, waId, sufixo: 'HORA1' });
      const antiga = montar('texto', { numero: numeros.principal, waId, sufixo: 'HORA2' });
      const horarioDaNova = Number(nova.messages[0].timestamp);

      antiga.messages[0].timestamp = String(horarioDaNova - JANELA_DE_SERVICO_MS / MS_POR_SEGUNDO);
      await processarEntrada(nova);
      await processarEntrada(antiga);

      const contato = await contatoPorWaId(tenants.principal, waId);
      const [conversa] = await conversasDoContato(tenants.principal, contato.id);

      expect(new Date(conversa.ultima_mensagem_em).getTime()).toBe(horarioDaNova * MS_POR_SEGUNDO);

      expect(new Date(conversa.janela_24h_expira_em).getTime()).toBe(
        horarioDaNova * MS_POR_SEGUNDO + JANELA_DE_SERVICO_MS,
      );
    });

    it('figurinha vira tipo outro, com tipo_externo sticker e sem conteúdo', async () => {
      const value = montar('figurinha', {
        numero: numeros.principal,
        waId: contatoDe('c6'),
        sufixo: 'FIG',
      });

      await processarEntrada(value);

      expect(await mensagemPorId(tenants.principal, value.messages[0].id)).toMatchObject({
        tipo: 'outro',
        tipo_externo: 'sticker',
        conteudo: null,
      });
    });
  });

  describe('RLS e número único', () => {
    it('o tenant A nunca vê canal nem mensagem do B; o mesmo phone_number_id não existe em dois tenants', async () => {
      const doOutro = montar('texto', {
        numero: numeros.outro,
        waId: contatoDe('c7'),
        sufixo: 'RLS',
      });

      await processarEntrada(doOutro);
      expect(await mensagemPorId(tenants.outro, doOutro.messages[0].id)).toBeDefined();

      expect(await mensagemPorId(tenants.principal, doOutro.messages[0].id)).toBeUndefined();

      const canaisVistosPeloA = await consultar(
        tenants.principal,
        `SELECT phone_number_id FROM modulo_atendimento.canais`,
      );

      expect(canaisVistosPeloA.map((canal) => canal.phone_number_id)).not.toContain(numeros.outro);
      expect(await contatoPorWaId(tenants.principal, contatoDe('c7'))).toBeUndefined();

      await expect(criarCanal(tenants.principal, numeros.outro)).rejects.toThrow();
    });
  });

  describe('pessoa do CRM e palavra de saída', () => {
    /** Entrega uma mensagem de texto de `waId` no canal do CRM. */
    const entregarTexto = (waId, texto, sufixo, numero = numeros.crm) => {
      const value = montar('texto', { numero, waId, sufixo });

      value.messages[0].text.body = texto;

      return { value, entrega: () => processarEntrada(value) };
    };

    it('o bot existe no tenant do CRM (pré-requisito)', async () => {
      expect(await buscarUsuarioBot(tenants.crm)).toBeTruthy();
    });

    it('com CRM, Assistente e bot, a pessoa do telefone é ligada ao contato e à conversa', async () => {
      const leadId = await criarPessoa(tenants.crm, UMA);

      await entregarTexto(waIdDe(UMA), 'Oi', 'LIGA1').entrega();

      const contato = await contatoPorWaId(tenants.crm, waIdDe(UMA));

      expect(contato.leadId).toBe(leadId);

      const [conversa] = await conversasDoContato(tenants.crm, contato.id);

      expect(conversa.leadId).toBe(leadId);
    });

    it('telefone sem pessoa no CRM: a pessoa é criada (origem whatsapp) e ligada ao contato e à conversa', async () => {
      const waId = waIdDe(DUAS);

      await entregarTexto(waId, 'Oi', 'LIGA2').entrega();

      const contato = await contatoPorWaId(tenants.crm, waId);

      expect(contato.leadId).toEqual(expect.any(String));

      const [pessoa] = await prisma.$queryRaw`
        SELECT telefone, origem_registro FROM modulo_crm.leads
        WHERE tenant_id = ${tenants.crm}::uuid AND id = ${contato.leadId}::uuid
      `;

      expect(pessoa).toEqual({ telefone: telefoneDe(DUAS), origem_registro: 'whatsapp' });
      expect((await conversasDoContato(tenants.crm, contato.id))[0].leadId).toBe(contato.leadId);

      // A mensagem seguinte reaproveita a pessoa, sem criar outra.
      await entregarTexto(waId, 'Oi de novo', 'LIGA2B').entrega();
      expect((await contatoPorWaId(tenants.crm, waId)).leadId).toBe(contato.leadId);
    });

    it('sem usuário bot (Assistente desligado): o contato fica sem pessoa e nada é criado', async () => {
      const waId = waIdDe(novaPessoa());
      const totalDeLeads = () =>
        prisma.$queryRaw`
          SELECT count(*)::int AS total FROM modulo_crm.leads
          WHERE tenant_id = ${tenants.semBot}::uuid
        `;

      expect(await buscarUsuarioBot(tenants.semBot)).toBeFalsy();

      await entregarTexto(waId, 'Oi', 'SEMBOT', numeros.semBot).entrega();

      const contato = await contatoPorWaId(tenants.semBot, waId);

      expect(contato.leadId).toBeNull();
      expect((await conversasDoContato(tenants.semBot, contato.id))[0].leadId).toBeNull();
      expect((await totalDeLeads())[0].total).toBe(NENHUMA);
    });

    it.each([
      ['PARAR', 'PARAR'],
      ['com espaços e minúsculas', '  parar '],
      ['com acento', 'Sáir'],
    ])('palavra de saída (%s) de contato ligado grava o opt-out', async (_caso, texto) => {
      const n = novaPessoa();
      const leadId = await criarPessoa(tenants.crm, n);
      const api = obterApiPublica(DEPENDENCIAS_DO_CRM.MODULO);

      expect(await api.podeReceberMarketing(tenants.crm, leadId)).toEqual({ permitido: true });

      await entregarTexto(waIdDe(n), texto, `SAI${n}`).entrega();

      expect(await api.podeReceberMarketing(tenants.crm, leadId)).toEqual({
        permitido: false,
        motivo: 'opt_out',
      });
    });

    it('texto que não é palavra de saída não grava opt-out', async () => {
      const n = novaPessoa();
      const leadId = await criarPessoa(tenants.crm, n);

      await entregarTexto(waIdDe(n), 'Quero parar de pagar mais caro', `NSAI${n}`).entrega();
      expect(await optOutDa(leadId)).toBeNull();
    });

    it('PARAR de número sem pessoa: cria a pessoa e grava o opt-out; a entrega repetida não duplica nada', async () => {
      const n = novaPessoa();
      const { value, entrega } = entregarTexto(waIdDe(n), 'PARAR', `NOVOPARAR${n}`);
      const pessoasDoTelefone = () =>
        prisma.$queryRaw`
          SELECT id::text AS id, marketing_opt_out_at AS "optOut"
          FROM modulo_crm.leads
          WHERE tenant_id = ${tenants.crm}::uuid AND telefone = ${telefoneDe(n)}
        `;

      expect(await pessoasDoTelefone()).toHaveLength(NENHUMA);

      await entrega();

      const pessoas = await pessoasDoTelefone();

      expect(pessoas).toHaveLength(UMA);
      leadsCriados.push(pessoas[0].id);
      expect(pessoas[0].optOut).not.toBeNull();

      const primeiroOptOut = pessoas[0].optOut;
      const repetida = await processarEntrada(value);

      expect(repetida).toMatchObject({ gravadas: NENHUMA, repetidas: UMA });
      expect(await pessoasDoTelefone()).toHaveLength(UMA);
      expect((await optOutDa(pessoas[0].id)).getTime()).toBe(primeiroOptOut.getTime());
    });

    it('palavra de saída de contato sem pessoa (sem bot) não grava nada', async () => {
      const optOuts = () =>
        prisma.$queryRaw`
          SELECT count(*)::int AS total FROM modulo_crm.leads
          WHERE tenant_id = ${tenants.semBot}::uuid AND marketing_opt_out_at IS NOT NULL
        `;
      const antesDosLeads = await optOuts();
      const waId = waIdDe(novaPessoa());
      const relatorio = await entregarTexto(waId, 'PARAR', 'SEMPESSOA', numeros.semBot).entrega();

      expect(relatorio).toMatchObject({ gravadas: UMA });
      expect((await contatoPorWaId(tenants.semBot, waId)).leadId).toBeNull();

      const depoisDosLeads = await optOuts();

      expect(depoisDosLeads[0].total).toBe(antesDosLeads[0].total);
    });
  });

  describe('mídia', () => {
    const imagem = (sufixo, waId) => montar('imagem', { numero: numeros.midia, waId, sufixo });

    it('com a flag ligada o job grava o arquivo na mensagem; repetir não baixa de novo', async () => {
      const value = imagem('MID1', contatoDe('c60'));

      await processarEntrada(value);
      expect(filas.enfileirarMidia).toHaveBeenCalledTimes(UMA);

      const job = jobDeMidia();

      expect(job).toMatchObject({
        tenantId: tenants.midia,
        canalId: canais.midia,
        mediaId: '300000000000001',
        mime: 'image/jpeg',
      });

      const graph = graphQueEntrega();
      const resultado = await baixar(job);

      expect(resultado.resultado).toBe('baixada');
      expect(graph).toHaveBeenCalledTimes(DUAS);

      const mensagem = await mensagemPorId(tenants.midia, value.messages[0].id);

      expect(mensagem.arquivoId).toBe(resultado.arquivoId);
      expect(mensagem.erro_codigo).toBeNull();

      expect(await arquivoPorId(tenants.midia, mensagem.arquivoId)).toMatchObject({
        estado: ESTADOS_DO_ARQUIVO.DISPONIVEL,
        modulo: MODULO_ATENDIMENTO,
      });

      // A mesma entrega de novo: não pede a mídia e o job, se vier, não baixa.
      filas.enfileirarMidia.mockClear();
      graph.mockClear();
      expect(await processarEntrada(value)).toMatchObject({ repetidas: UMA });
      expect(filas.enfileirarMidia).not.toHaveBeenCalled();
      expect((await baixar(job)).resultado).toBe('ja_resolvida');
      expect(graph).not.toHaveBeenCalled();
    });

    it('com a cota estourada o arquivo fica indisponível e ligado à mensagem', async () => {
      configurarArmazenamento({ config: { STORAGE_COTA_BYTES: UMA }, provedor });

      const value = imagem('MID2', contatoDe('c61'));

      await processarEntrada(value);
      graphQueEntrega();

      const resultado = await baixar(jobDeMidia());

      expect(resultado.resultado).toBe('baixada');

      const mensagem = await mensagemPorId(tenants.midia, value.messages[0].id);

      expect(mensagem.arquivoId).toBe(resultado.arquivoId);

      expect(await arquivoPorId(tenants.midia, mensagem.arquivoId)).toMatchObject({
        estado: ESTADOS_DO_ARQUIVO.INDISPONIVEL,
        motivo: MOTIVOS_DE_INDISPONIVEL.COTA_ESTOURADA,
      });
    });

    it('download falhando: só a última tentativa marca midia_indisponivel, sem arquivo', async () => {
      const value = imagem('MID3', contatoDe('c62'));

      await processarEntrada(value);

      const job = jobDeMidia();

      vi.stubGlobal(
        'fetch',
        vi.fn(async () => {
          throw new Error('rede caiu');
        }),
      );

      await expect(baixar(job)).rejects.toBeDefined();
      expect((await mensagemPorId(tenants.midia, value.messages[0].id)).erro_codigo).toBeNull();

      await expect(baixar(job, { tentativaFinal: true })).rejects.toBeDefined();

      expect(await mensagemPorId(tenants.midia, value.messages[0].id)).toMatchObject({
        erro_codigo: ERROS_DA_MENSAGEM.MIDIA_INDISPONIVEL,
        arquivoId: null,
      });
    });

    it('tipo fora da lista: midia_indisponivel sem tentar de novo', async () => {
      const value = imagem('MID4', contatoDe('c63'));

      value.messages[0].image.mime_type = 'image/gif';
      await processarEntrada(value);
      graphQueEntrega({ mime: 'image/gif' });

      await expect(baixar(jobDeMidia())).rejects.toMatchObject({ name: 'UnrecoverableError' });

      expect(await mensagemPorId(tenants.midia, value.messages[0].id)).toMatchObject({
        erro_codigo: ERROS_DA_MENSAGEM.MIDIA_INDISPONIVEL,
        arquivoId: null,
      });
    });

    it('flag desligada: grava a mensagem e não enfileira; ligada depois, a repetida pede a mídia', async () => {
      await definirFlags(tenants.midia, [FLAGS.canal]);

      const value = imagem('MID5', contatoDe('c64'));

      try {
        expect(await processarEntrada(value)).toMatchObject({ gravadas: UMA });
        expect(filas.enfileirarMidia).not.toHaveBeenCalled();

        const mensagem = await mensagemPorId(tenants.midia, value.messages[0].id);

        expect(mensagem).toMatchObject({ tipo: 'imagem', arquivoId: null, erro_codigo: null });

        await definirFlags(tenants.midia, [FLAGS.canal, FLAGS.midia]);
        expect(await processarEntrada(value)).toMatchObject({ repetidas: UMA });
        expect(filas.enfileirarMidia).toHaveBeenCalledTimes(UMA);
      } finally {
        await definirFlags(tenants.midia, [FLAGS.canal, FLAGS.midia]);
      }
    });
  });

  describe('efeitos refeitos na entrega repetida', () => {
    const textoDe = (n, texto, sufixo) => {
      const value = montar('texto', { numero: numeros.crm, waId: waIdDe(n), sufixo });

      value.messages[0].text.body = texto;

      return value;
    };
    const mensagensDe = (value) =>
      consultar(
        tenants.crm,
        `SELECT count(*)::int AS total FROM modulo_atendimento.mensagens WHERE external_id = $1`,
        value.messages[0].id,
      );

    it('CRM desligado na primeira entrega: a repetida liga a pessoa e grava o opt-out', async () => {
      const n = novaPessoa();
      const leadId = await criarPessoa(tenants.crm, n);
      const value = textoDe(n, 'PARAR', 'REF1');

      await definirModulo(tenants.crm, DEPENDENCIAS_DO_CRM.MODULO, false);

      try {
        expect(await processarEntrada(value)).toMatchObject({ gravadas: UMA });
      } finally {
        await definirModulo(tenants.crm, DEPENDENCIAS_DO_CRM.MODULO, true);
      }

      expect((await contatoPorWaId(tenants.crm, waIdDe(n))).leadId).toBeNull();
      expect(await optOutDa(leadId)).toBeNull();

      expect(await processarEntrada(value)).toMatchObject({ gravadas: NENHUMA, repetidas: UMA });

      const contato = await contatoPorWaId(tenants.crm, waIdDe(n));

      expect(contato.leadId).toBe(leadId);
      expect((await conversasDoContato(tenants.crm, contato.id))[0].leadId).toBe(leadId);
      expect(await optOutDa(leadId)).not.toBeNull();
      expect((await mensagensDe(value))[0].total).toBe(UMA);
    });

    it('pessoa criada na primeira entrega: já liga e grava o opt-out; a repetida não duplica nem muda a data', async () => {
      const n = novaPessoa();
      const value = textoDe(n, 'Sair', 'REF2');

      expect(await processarEntrada(value)).toMatchObject({ gravadas: UMA });

      const { leadId } = await contatoPorWaId(tenants.crm, waIdDe(n));

      expect(leadId).toEqual(expect.any(String));

      const primeiro = await optOutDa(leadId);

      expect(primeiro).not.toBeNull();

      expect(await processarEntrada(value)).toMatchObject({ repetidas: UMA });
      expect((await contatoPorWaId(tenants.crm, waIdDe(n))).leadId).toBe(leadId);
      expect((await optOutDa(leadId)).getTime()).toBe(primeiro.getTime());
      expect((await mensagensDe(value))[0].total).toBe(UMA);
    });

    it('opt-out revertido no CRM não volta com a próxima mensagem; um PARAR novo vale', async () => {
      const n = novaPessoa();
      const leadId = await criarPessoa(tenants.crm, n);
      const parar = textoDe(n, 'Parar.', 'REV1');
      const reverter = () =>
        prisma.$executeRaw`
          UPDATE modulo_crm.leads SET marketing_opt_out_at = NULL WHERE id = ${leadId}::uuid
        `;

      await processarEntrada(parar);
      expect(await optOutDa(leadId)).not.toBeNull();

      await reverter();
      await processarEntrada(textoDe(n, 'Bom dia', 'REV2'));
      await processarEntrada(parar);
      expect(await optOutDa(leadId)).toBeNull();

      await processarEntrada(textoDe(n, 'stop 🙏', 'REV3'));
      expect(await optOutDa(leadId)).not.toBeNull();
    });

    it('PARAR que ficou pendente (CRM desligado) é aplicado na mensagem seguinte', async () => {
      const n = novaPessoa();
      const leadId = await criarPessoa(tenants.crm, n);

      await definirModulo(tenants.crm, DEPENDENCIAS_DO_CRM.MODULO, false);

      try {
        await processarEntrada(textoDe(n, 'PARAR', 'PEND1'));
      } finally {
        await definirModulo(tenants.crm, DEPENDENCIAS_DO_CRM.MODULO, true);
      }

      expect(await optOutDa(leadId)).toBeNull();
      await processarEntrada(textoDe(n, 'Oi', 'PEND2'));
      expect(await optOutDa(leadId)).not.toBeNull();
    });

    it('repetir de novo mantém a data do primeiro opt-out', async () => {
      const n = novaPessoa();
      const leadId = await criarPessoa(tenants.crm, n);
      const value = textoDe(n, 'STOP', 'REF3');

      await processarEntrada(value);

      const primeiro = await optOutDa(leadId);

      expect(primeiro).not.toBeNull();
      await processarEntrada(value);
      expect((await optOutDa(leadId)).getTime()).toBe(primeiro.getTime());
    });
  });
});
