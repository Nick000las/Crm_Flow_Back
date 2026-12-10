/**
 * @file Aceite das leituras do inbox (S1-E01) contra o Postgres: RLS entre tenants, ordem pela
 * última atividade com desempate pelo id, cursor sem pular nem repetir (inclusive no mesmo
 * instante e no mesmo milissegundo), recorte do OPERADOR e mensagens com mídia e citação.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com
 * `CRM_DB_TESTS=1`. Exige as migrations 0070 a 0074. A API do CRM é dublada (sem pessoa
 * vinculada aqui): o nome da pessoa tem teste próprio no service.
 */
import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient } from '#core/db/tenantClient.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';

import {
  buscarConversaDoInbox,
  listarConversasDoInbox,
  listarMensagensDaConversa,
} from './adapters/inbox.repository.js';
import { listarConversas, listarMensagens, obterConversa } from './services/inbox.service.js';

vi.mock('#core/registry/modules.js', () => ({
  obterApiPublica: () => ({ buscarPessoasParaVinculo: async () => ({ itens: [] }) }),
}));

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const LIMITE_ALEATORIO = 1_000_000_000;
const PAGINA_PEQUENA = 2;
const RESUMO = 120;
const TUDO = 100;

/** Instantes fixos (sem fuso, como as colunas `TIMESTAMP`). */
const T = Object.freeze({
  MAIS_NOVA: '2026-12-06 12:00:00.000300',
  EMPATE: '2026-12-06 11:00:00.000000',
  MESMO_MS_A: '2026-12-06 10:00:00.000200',
  MESMO_MS_B: '2026-12-06 10:00:00.000100',
  MAIS_ANTIGA: '2026-12-06 09:00:00.000000',
});

rodar('Leituras do inbox (S1-E01) no banco (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const donoA = randomUUID();
  const operador1 = randomUUID();
  const operador2 = randomUUID();
  const donoB = randomUUID();
  /** @type {Record<string, string>} */
  const conversas = {};
  let conversaB = '';
  let arquivoId = '';
  /** @type {Record<string, string>} */
  const mensagens = {};

  const leitor = (tenantId, userId, role) => ({ tenantId, userId, role });

  /** Todas as páginas da lista, seguindo o cursor. */
  async function todasAsPaginas(quem, filtro) {
    const ids = [];
    let cursor;

    do {
      const pagina = await listarConversas(quem, { ...filtro, limite: PAGINA_PEQUENA, cursor });

      ids.push(...pagina.itens.map((item) => item.id));
      cursor = pagina.proximoCursor ?? undefined;
    } while (cursor);

    return ids;
  }

  /**
   * @param {string} tenantId
   * @param {string} canalId
   * @param {{ chave: string, ultima: string, responsavel?: string | null, status?: string }} dados
   */
  async function criarConversa(tenantId, canalId, { chave, ultima, responsavel = null, status }) {
    const waId = `55119${randomInt(LIMITE_ALEATORIO)}`;
    const [contato] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.contatos_canal (tenant_id, canal_id, identificador_externo, nome_perfil)
      VALUES (${tenantId}::uuid, ${canalId}::uuid, ${waId}, ${chave})
      RETURNING id::text
    `;
    const [conversa] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.conversas
        (tenant_id, canal_id, contato_id, usuario_atribuido_id, status, ultima_mensagem_em)
      VALUES (${tenantId}::uuid, ${canalId}::uuid, ${contato.id}::uuid, ${responsavel}::uuid,
              ${status ?? 'aberta'}, ${ultima}::timestamp)
      RETURNING id::text
    `;

    return conversa.id;
  }

  /**
   * @param {string} tenantId
   * @param {string} canalId
   * @param {string} conversaId
   * @param {Record<string, unknown>} dados
   */
  async function criarMensagem(tenantId, canalId, conversaId, dados) {
    const [linha] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.mensagens
        (tenant_id, conversa_id, canal_id, usuario_id, direcao, tipo, tipo_envio, conteudo,
         status_entrega, external_id, arquivo_id, conteudo_saida, envio_estado, erro_codigo,
         created_at)
      VALUES (${tenantId}::uuid, ${conversaId}::uuid, ${canalId}::uuid,
              ${dados.usuarioId ?? null}::uuid, ${dados.direcao}, ${dados.tipo ?? 'texto'},
              ${dados.tipoEnvio ?? null}, ${dados.conteudo ?? null},
              ${dados.statusEntrega ?? 'enviado'}, ${dados.externalId ?? null},
              ${dados.arquivoId ?? null}::uuid, ${dados.saida ?? null}::jsonb,
              ${dados.envioEstado ?? null}, ${dados.erroCodigo ?? null}, ${dados.em}::timestamp)
      RETURNING id::text
    `;

    return linha.id;
  }

  beforeAll(async () => {
    for (const [tenantId, nome] of [
      [tenantA, 'SMOKE inbox A'],
      [tenantB, 'SMOKE inbox B'],
    ]) {
      await prisma.tenant.create({
        data: { id: tenantId, nome, subdomain: `smoke-inb-${tenantId.slice(0, TAMANHO_SUFIXO)}` },
      });
    }

    for (const [id, tenantId, nome, role] of [
      [donoA, tenantA, 'Dona A', ROLES.DONO],
      [operador1, tenantA, 'Op Um', ROLES.OPERADOR],
      [operador2, tenantA, 'Op Dois', ROLES.OPERADOR],
      [donoB, tenantB, 'Dono B', ROLES.DONO],
    ]) {
      await prisma.usuario.create({
        data: { id, tenantId, nome, email: `${id}@smoke.test`, senhaHash: 'test', role },
      });
    }

    const canal = async (tenantId) =>
      (
        await prisma.$queryRaw`
          INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id, estado)
          VALUES (${tenantId}::uuid, 'whatsapp', 'Canal SMOKE', ${`96${randomInt(LIMITE_ALEATORIO)}`}, 'ativo')
          RETURNING id::text
        `
      )[0].id;

    const canalA = await canal(tenantA);
    const canalB = await canal(tenantB);

    conversas.maisNova = await criarConversa(tenantA, canalA, {
      chave: 'mais-nova',
      ultima: T.MAIS_NOVA,
      responsavel: operador1,
    });

    conversas.empate1 = await criarConversa(tenantA, canalA, { chave: 'e1', ultima: T.EMPATE });
    conversas.empate2 = await criarConversa(tenantA, canalA, { chave: 'e2', ultima: T.EMPATE });

    conversas.mesmoMsA = await criarConversa(tenantA, canalA, {
      chave: 'ms-a',
      ultima: T.MESMO_MS_A,
      responsavel: operador2,
    });

    conversas.mesmoMsB = await criarConversa(tenantA, canalA, {
      chave: 'ms-b',
      ultima: T.MESMO_MS_B,
      status: 'resolvida',
    });

    conversas.maisAntiga = await criarConversa(tenantA, canalA, {
      chave: 'antiga',
      ultima: T.MAIS_ANTIGA,
      responsavel: operador1,
      status: 'pausada',
    });

    conversaB = await criarConversa(tenantB, canalB, { chave: 'b', ultima: T.MAIS_NOVA });

    [{ id: arquivoId }] = await prisma.$queryRaw`
      INSERT INTO public.arquivos (tenant_id, modulo, mime, tamanho_bytes, chave, estado)
      VALUES (${tenantA}::uuid, 'atendimento', 'application/pdf', 10,
              ${`smoke/inbox/${randomUUID()}`}, 'disponivel')
      RETURNING id::text
    `;

    const doCliente = 'wamid.SMOKE.INBOX.1';

    mensagens.cliente = await criarMensagem(tenantA, canalA, conversas.maisNova, {
      direcao: 'entrada',
      conteudo: 'Oi, quero um orçamento',
      externalId: doCliente,
      em: T.MAIS_ANTIGA,
    });

    // Duas no mesmo instante: a ordem de gravação (`seq`, R-28) desempata.
    mensagens.empateA = await criarMensagem(tenantA, canalA, conversas.maisNova, {
      direcao: 'saida',
      usuarioId: operador1,
      tipoEnvio: 'manual',
      conteudo: 'Claro!',
      statusEntrega: 'lido',
      envioEstado: 'enviado',
      saida: JSON.stringify({ tipo: 'texto', texto: 'Claro!', respondendoA: doCliente }),
      em: T.EMPATE,
    });

    mensagens.empateB = await criarMensagem(tenantA, canalA, conversas.maisNova, {
      direcao: 'saida',
      tipoEnvio: 'ia',
      conteudo: 'Posso ajudar?',
      statusEntrega: 'falhou',
      envioEstado: 'falhou',
      erroCodigo: 'fora_da_janela',
      em: T.EMPATE,
    });

    mensagens.documento = await criarMensagem(tenantA, canalA, conversas.maisNova, {
      direcao: 'saida',
      usuarioId: operador1,
      tipoEnvio: 'manual',
      tipo: 'documento',
      conteudo: 'Segue',
      arquivoId,
      saida: JSON.stringify({
        tipo: 'midia',
        midia: 'documento',
        arquivoId,
        nomeDoArquivo: 'o.pdf',
      }),
      em: T.MAIS_NOVA,
    });

    await criarMensagem(tenantB, canalB, conversaB, {
      direcao: 'entrada',
      conteudo: 'segredo do tenant B',
      em: T.MAIS_NOVA,
    });
  });

  afterAll(async () => {
    await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });

    const restantes = await prisma.tenant.count({ where: { id: { in: [tenantA, tenantB] } } });

    await encerrarCache();
    expect(restantes).toBe(0);
  });

  it('1. RLS: o tenant B não lê conversa nem mensagem do A, nem pelo id', async () => {
    const todasDoB = await listarConversasDoInbox(tenantB, {
      recorte: { todos: true, usuarioId: null, semDono: false },
      posicao: null,
      quantos: TUDO,
      tamanhoDoResumo: RESUMO,
    });

    expect(todasDoB.map((linha) => linha.id)).toEqual([conversaB]);
    expect(await buscarConversaDoInbox(tenantB, conversas.maisNova, RESUMO)).toBeNull();

    expect(
      await listarMensagensDaConversa(tenantB, {
        conversaId: conversas.maisNova,
        posicao: null,
        quantos: TUDO,
      }),
    ).toEqual([]);

    await expect(
      obterConversa(leitor(tenantB, donoB, ROLES.DONO), conversas.maisNova),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });
  });

  it('2. ordem pela atividade e id; o cursor percorre tudo sem pular nem repetir', async () => {
    const [empateMaior, empateMenor] = [conversas.empate1, conversas.empate2].sort().reverse();
    const esperado = [
      conversas.maisNova,
      empateMaior,
      empateMenor,
      conversas.mesmoMsA,
      conversas.mesmoMsB,
      conversas.maisAntiga,
    ];

    const ids = await todasAsPaginas(leitor(tenantA, donoA, ROLES.DONO), { escopo: 'todas' });

    expect(ids).toEqual(esperado);
  });

  it('3. OPERADOR: as suas e as sem dono; minhas; sem dono; e o filtro de status', async () => {
    const op1 = leitor(tenantA, operador1, ROLES.OPERADOR);

    expect(new Set(await todasAsPaginas(op1, { escopo: 'todas' }))).toEqual(
      new Set([
        conversas.maisNova,
        conversas.empate1,
        conversas.empate2,
        conversas.mesmoMsB,
        conversas.maisAntiga,
      ]),
    );

    expect(await todasAsPaginas(op1, { escopo: 'minhas' })).toEqual([
      conversas.maisNova,
      conversas.maisAntiga,
    ]);

    expect(new Set(await todasAsPaginas(op1, { escopo: 'sem_dono' }))).toEqual(
      new Set([conversas.empate1, conversas.empate2, conversas.mesmoMsB]),
    );

    expect(
      await todasAsPaginas(op1, { escopo: 'todas', status: ['pausada', 'resolvida'] }),
    ).toEqual([conversas.mesmoMsB, conversas.maisAntiga]);

    await expect(obterConversa(op1, conversas.mesmoMsA)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
    });
  });

  it('4. item da lista: contato, responsável e a última mensagem', async () => {
    const conversa = await obterConversa(leitor(tenantA, donoA, ROLES.DONO), conversas.maisNova);

    expect(conversa).toMatchObject({
      id: conversas.maisNova,
      status: 'aberta',
      contato: { nomePerfil: 'mais-nova', telefone: expect.stringMatching(/^\+55119\d+$/) },
      responsavel: { id: operador1, nome: 'Op Um' },
      ultimaMensagem: { id: mensagens.documento, tipo: 'documento', resumo: 'Segue' },
    });
  });

  it('5. mensagens da mais nova para a mais antiga, com mídia, autor, erro e citação', async () => {
    const op1 = leitor(tenantA, operador1, ROLES.OPERADOR);
    const itens = [];
    let cursor;

    do {
      const pagina = await listarMensagens(op1, conversas.maisNova, {
        limite: PAGINA_PEQUENA,
        cursor,
      });

      itens.push(...pagina.itens);
      cursor = pagina.proximoCursor ?? undefined;
    } while (cursor);

    // R-28: no mesmo instante, a gravada depois vem antes (da mais nova para a mais antiga).
    expect(itens.map((item) => item.id)).toEqual([
      mensagens.documento,
      mensagens.empateB,
      mensagens.empateA,
      mensagens.cliente,
    ]);

    const porId = Object.fromEntries(itens.map((item) => [item.id, item]));

    expect(porId[mensagens.documento].midia).toEqual({
      arquivoId,
      mime: 'application/pdf',
      nome: 'o.pdf',
      disponivel: true,
    });

    expect(porId[mensagens.empateA]).toMatchObject({
      autor: { tipo: 'atendente', usuarioId: operador1, nome: 'Op Um' },
      statusEntrega: 'lido',
      respondendoA: mensagens.cliente,
    });

    expect(porId[mensagens.empateB]).toMatchObject({
      autor: { tipo: 'bot', nome: 'Assistente' },
      statusEntrega: 'falhou',
      envioEstado: 'falhou',
      erroCodigo: 'fora_da_janela',
    });

    expect(porId[mensagens.cliente]).toMatchObject({
      autor: { tipo: 'cliente' },
      statusEntrega: null,
    });

    const op2 = leitor(tenantA, operador2, ROLES.OPERADOR);

    await expect(
      listarMensagens(op2, conversas.maisNova, { limite: PAGINA_PEQUENA }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });
  });
});
