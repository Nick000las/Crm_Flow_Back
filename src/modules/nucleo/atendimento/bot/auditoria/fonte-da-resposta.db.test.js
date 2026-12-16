import { randomBytes, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';

import { consultarFonteDaResposta } from './services/fonte-da-resposta.service.js';

/**
 * Testes de banco do S2-C04 (fonte da resposta do bot): o dono e o operador que vê a conversa leem
 * documento, página e um trecho curto; o operador sem vínculo, outro tenant e mensagem sem rodada
 * recebem 404; trecho que saiu da base aparece como indisponível; o texto além de 200 caracteres
 * nunca sai.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com `CRM_DB_TESTS=1`.
 */
const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 60_000;
const LIMITE_DO_TRECHO = 200;
const SUFIXO_DO_TELEFONE = 4;
const BYTES_DO_HASH = 32;
const PONTUACAO_DO_TRECHO = 0.91;
const PONTUACAO_DO_TRECHO_APAGADO = 0.4;
const PAGINA_DO_TRECHO = 2;
const SUFIXO = 8;
const DIMENSOES_DO_VETOR = 1536;
const VETOR_ZERO = `[${Array(DIMENSOES_DO_VETOR).fill('0').join(',')}]`;
const CAUDA = 'FIM-DO-TEXTO-QUE-NAO-PODE-SAIR';
const TAMANHO_DO_PREFIXO = 260;
const TEXTO_DO_TRECHO = `Entregamos em cinco dias úteis para todo o estado. ${'z'.repeat(TAMANHO_DO_PREFIXO)}${CAUDA}`;

rodar('Fonte da resposta do bot (S2-C04) no banco', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenants = { a: randomUUID(), b: randomUUID() };
  const usuarios = { dono: randomUUID(), responsavel: randomUUID(), outro: randomUUID() };
  const ids = {};

  /** @param {string} tenantId @param {string} sql @param {...unknown} params */
  const executar = (tenantId, sql, ...params) =>
    getTenantClient(tenantId, (tx) => tx.$queryRawUnsafe(sql, ...params));

  beforeAll(async () => {
    for (const [chave, tenantId] of Object.entries(tenants)) {
      await prisma.tenant.create({
        data: {
          id: tenantId,
          nome: `SMOKE fonte ${chave}`,
          subdomain: `smoke-fonte-${tenantId.slice(0, SUFIXO)}`,
        },
      });
    }

    await prisma.usuario.create({
      data: {
        id: usuarios.dono,
        tenantId: tenants.a,
        nome: 'Dono',
        email: `${usuarios.dono}@smoke.test`,
        role: ROLES.DONO,
        ativo: true,
      },
    });

    for (const chave of ['responsavel', 'outro']) {
      await prisma.usuario.create({
        data: {
          id: usuarios[chave],
          tenantId: tenants.a,
          nome: chave,
          email: `${usuarios[chave]}@smoke.test`,
          role: ROLES.OPERADOR,
          ativo: true,
        },
      });
    }

    ids.canal = (
      await executar(
        tenants.a,
        `INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id)
         VALUES ($1::uuid, 'whatsapp', 'Canal de teste', $2) RETURNING id::text AS id`,
        tenants.a,
        randomUUID(),
      )
    )[0].id;

    const identificador = `5511${randomBytes(SUFIXO_DO_TELEFONE).readUInt32BE(0)}`;

    ids.contato = (
      await executar(
        tenants.a,
        `INSERT INTO modulo_atendimento.contatos_canal (tenant_id, canal_id, identificador_externo)
         VALUES ($1::uuid, $2::uuid, $3) RETURNING id::text AS id`,
        tenants.a,
        ids.canal,
        identificador,
      )
    )[0].id;

    ids.conversa = (
      await executar(
        tenants.a,
        `INSERT INTO modulo_atendimento.conversas (tenant_id, canal_id, contato_id, usuario_atribuido_id)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid) RETURNING id::text AS id`,
        tenants.a,
        ids.canal,
        ids.contato,
        usuarios.responsavel,
      )
    )[0].id;

    ids.entrada = await inserirMensagem('entrada');
    ids.resposta = await inserirMensagem('saida');

    ids.documento = (
      await executar(
        tenants.a,
        `INSERT INTO modulo_atendimento.documentos_conhecimento (tenant_id, nome, tipo, tamanho_bytes, hash_sha256, estado)
         VALUES ($1::uuid, 'Política de entrega', 'txt', 500, $2, 'pronto') RETURNING id::text AS id`,
        tenants.a,
        randomBytes(BYTES_DO_HASH).toString('hex'),
      )
    )[0].id;

    ids.trecho = (
      await executar(
        tenants.a,
        `INSERT INTO modulo_atendimento.trechos_conhecimento (tenant_id, documento_id, posicao, texto, pagina, tokens, embedding)
         VALUES ($1::uuid, $2::uuid, 0, $3, 2, 40, $4::vector) RETURNING id::text AS id`,
        tenants.a,
        ids.documento,
        TEXTO_DO_TRECHO,
        VETOR_ZERO,
      )
    )[0].id;

    ids.trechoApagado = randomUUID();

    await executar(
      tenants.a,
      `INSERT INTO modulo_atendimento.rodadas_bot (tenant_id, conversa_id, mensagem_id, estado, resposta_mensagem_id, fontes)
       VALUES ($1::uuid, $2::uuid, $3::uuid, 'processando', $4::uuid, $5::jsonb)`,
      tenants.a,
      ids.conversa,
      ids.entrada,
      ids.resposta,
      JSON.stringify({
        conhecimento: {
          modo: 'hibrido',
          trechos: [
            { trechoId: ids.trecho, documentoId: ids.documento, pontuacao: PONTUACAO_DO_TRECHO },
            {
              trechoId: ids.trechoApagado,
              documentoId: randomUUID(),
              pontuacao: PONTUACAO_DO_TRECHO_APAGADO,
            },
          ],
        },
        instrucoes: true,
        faq: [{ id: null, titulo: 'Entregam aos sábados?' }],
        // S2-AJ09: a primeira versão citava preço sem fonte e foi refeita.
        travaComercial: {
          resultado: 'regenerada',
          regeneracoes: 1,
          chamadasExtras: 1,
          violacoes: [{ tipo: 'valor', trecho: 'R$ 999,00', regra: 'sem_fonte' }],
        },
      }),
    );
  }, TIMEOUT_MS);

  /** @param {'entrada' | 'saida'} direcao */
  async function inserirMensagem(direcao) {
    return (
      await executar(
        tenants.a,
        `INSERT INTO modulo_atendimento.mensagens (tenant_id, conversa_id, canal_id, direcao, tipo, conteudo)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4, 'texto', 'oi') RETURNING id::text AS id`,
        tenants.a,
        ids.conversa,
        ids.canal,
        direcao,
      )
    )[0].id;
  }

  afterAll(async () => {
    await prisma.$executeRawUnsafe(
      `DELETE FROM modulo_atendimento.rodadas_bot WHERE tenant_id = ANY($1::uuid[])`,
      Object.values(tenants),
    );

    await prisma.tenant.deleteMany({ where: { id: { in: Object.values(tenants) } } });
  }, TIMEOUT_MS);

  const leitor = (tenantId, userId, role) => ({ tenantId, userId, role });

  it('o dono lê documento, página e trecho curto mascarado, sem o texto inteiro', async () => {
    const fonte = await consultarFonteDaResposta(leitor(tenants.a, usuarios.dono, ROLES.DONO), {
      conversaId: ids.conversa,
      mensagemId: ids.resposta,
    });

    expect(fonte.documentos[0]).toMatchObject({
      documentoId: ids.documento,
      titulo: 'Política de entrega',
      disponivel: true,
      paginas: [PAGINA_DO_TRECHO],
      pontuacao: PONTUACAO_DO_TRECHO,
    });

    expect(fonte.documentos[0].trecho.texto.length).toBeLessThanOrEqual(LIMITE_DO_TRECHO);
    expect(JSON.stringify(fonte)).not.toContain(CAUDA);
    expect(fonte.regrasDoDono).toEqual({ instrucoes: true });

    expect(fonte.travaComercial).toEqual({
      resultado: 'regenerada',
      regeneracoes: 1,
      violacoes: [{ tipo: 'valor', regra: 'sem_fonte', trecho: 'R$ 999,00' }],
    });
  });

  it('trecho que saiu da base aparece como indisponível', async () => {
    const fonte = await consultarFonteDaResposta(leitor(tenants.a, usuarios.dono, ROLES.DONO), {
      conversaId: ids.conversa,
      mensagemId: ids.resposta,
    });

    expect(fonte.documentos.some((documento) => documento.disponivel === false)).toBe(true);
  });

  it('o operador responsável pela conversa também lê a fonte', async () => {
    const fonte = await consultarFonteDaResposta(
      leitor(tenants.a, usuarios.responsavel, ROLES.OPERADOR),
      { conversaId: ids.conversa, mensagemId: ids.resposta },
    );

    expect(fonte.documentos[0].titulo).toBe('Política de entrega');
  });

  it('operador que não vê a conversa (atribuída a outro) recebe 404', async () => {
    await expect(
      consultarFonteDaResposta(leitor(tenants.a, usuarios.outro, ROLES.OPERADOR), {
        conversaId: ids.conversa,
        mensagemId: ids.resposta,
      }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });
  });

  it('outro tenant não enxerga a conversa: 404', async () => {
    await expect(
      consultarFonteDaResposta(leitor(tenants.b, usuarios.dono, ROLES.DONO), {
        conversaId: ids.conversa,
        mensagemId: ids.resposta,
      }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });
  });

  it('mensagem que não saiu de uma rodada do bot (entrada do cliente): 404', async () => {
    await expect(
      consultarFonteDaResposta(leitor(tenants.a, usuarios.dono, ROLES.DONO), {
        conversaId: ids.conversa,
        mensagemId: ids.entrada,
      }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });
  });
});
