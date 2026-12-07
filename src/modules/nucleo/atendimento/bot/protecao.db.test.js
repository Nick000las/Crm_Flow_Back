import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';

import { MODULO_ATENDIMENTO } from '../constants.js';
import {
  conversaTemPausaAtiva,
  encerrarPausa,
  inserirPausa,
  lerSinaisDeLoop,
  reservarAvisoSemIA,
} from './adapters/protecao.repository.js';

/**
 * S1-C11 e S1-C12 contra o Postgres: a pausa do anti-loop (`pausas_bot`, 0086) é uma ativa por
 * conversa, com CHECK do motivo e RLS; os sinais do loop contam as rodadas entregues na
 * janela; o aviso do plano B é reservado uma vez por conversa no período.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com
 * `CRM_DB_TESTS=1`. Exige as migrations 0070 a 0077 e 0086.
 */

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const LIMITE_ALEATORIO = 1_000_000_000;
const UMA = 1;
const DUAS = 2;
const PARALELAS = 5;
const JANELA_CURTA = 300;
const JANELA_LONGA = 3_600;
const PERIODO = 86_400;
const COMPARADAS = 10;
const RECENTE = 10;

rodar('Proteção do bot (S1-C11, S1-C12) no banco (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const numeroA = `96${randomInt(LIMITE_ALEATORIO)}1`;
  let canalA = '';
  let contatoA = '';
  let conversaA = '';
  let sequencia = 0;

  /** Grava uma mensagem na conversa A. */
  const mensagem = async ({ direcao = 'entrada', texto = 'Oi', tipoEnvio = null } = {}) =>
    (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.mensagens
          (tenant_id, conversa_id, canal_id, direcao, tipo, tipo_envio, conteudo, external_id)
        VALUES (${tenantA}::uuid, ${conversaA}::uuid, ${canalA}::uuid, ${direcao}, 'texto',
                ${tipoEnvio}, ${texto},
                ${`wamid.SMOKE.PROT.${(sequencia += UMA)}.${randomInt(LIMITE_ALEATORIO)}`})
        RETURNING id::text
      `
    )[0].id;

  /** Grava uma rodada decidida na conversa A, `segundosAtras` no passado. */
  const rodada = async ({ entrega = 'envio', motivo = 'decisao_do_modelo', segundosAtras = 0 }) => {
    const mensagemId = await mensagem();

    return (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.rodadas_bot
          (tenant_id, conversa_id, mensagem_id, estado, decisao, motivo, entrega, created_at)
        VALUES (${tenantA}::uuid, ${conversaA}::uuid, ${mensagemId}::uuid, 'concluida',
                ${entrega === 'envio' ? 'responder' : 'transbordar'}, ${motivo}, ${entrega},
                CURRENT_TIMESTAMP - make_interval(secs => ${segundosAtras}))
        RETURNING id::text
      `
    )[0].id;
  };

  const novaConversa = async () =>
    (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.conversas
          (tenant_id, canal_id, contato_id, modo_ia, janela_24h_expira_em, status)
        VALUES (${tenantA}::uuid, ${canalA}::uuid, ${contatoA}::uuid, 'autopilot',
                now() + interval '24 hours', 'resolvida')
        RETURNING id::text
      `
    )[0].id;

  beforeAll(async () => {
    for (const [tenantId, nome] of [
      [tenantA, 'SMOKE protecao A'],
      [tenantB, 'SMOKE protecao B'],
    ]) {
      await prisma.tenant.create({
        data: { id: tenantId, nome, subdomain: `smoke-prot-${tenantId.slice(0, TAMANHO_SUFIXO)}` },
      });

      await prisma.tenantModule.create({ data: { tenantId, moduleKey: MODULO_ATENDIMENTO } });
    }

    canalA = (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id, estado)
        VALUES (${tenantA}::uuid, 'whatsapp', 'Canal da proteção', ${numeroA}, 'ativo')
        RETURNING id::text
      `
    )[0].id;

    contatoA = (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.contatos_canal (tenant_id, canal_id, identificador_externo)
        VALUES (${tenantA}::uuid, ${canalA}::uuid, '5511911116666')
        RETURNING id::text
      `
    )[0].id;
  });

  beforeEach(async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    // Conversa nova a cada teste; a anterior fica resolvida (o índice único é da não resolvida).
    await prisma.$executeRaw`
      UPDATE modulo_atendimento.conversas SET status = 'resolvida'
      WHERE tenant_id = ${tenantA}::uuid
    `;

    conversaA = (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.conversas
          (tenant_id, canal_id, contato_id, modo_ia, janela_24h_expira_em)
        VALUES (${tenantA}::uuid, ${canalA}::uuid, ${contatoA}::uuid, 'autopilot',
                now() + interval '24 hours')
        RETURNING id::text
      `
    )[0].id;
  });

  afterAll(async () => {
    await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });

    const restantes = await prisma.tenant.count({ where: { id: { in: [tenantA, tenantB] } } });

    vi.restoreAllMocks();
    await encerrarCache();
    expect(restantes).toBe(0);
  });

  it('pausa: uma ativa por conversa, mesmo em paralelo; encerrar libera a próxima', async () => {
    const mensagemId = await mensagem();
    const pausa = { conversaId: conversaA, mensagemId, motivo: 'eco' };

    const gravadas = await Promise.all(
      Array.from({ length: PARALELAS }, () => inserirPausa(tenantA, pausa)),
    );

    expect(gravadas.filter(Boolean)).toHaveLength(UMA);
    expect(await conversaTemPausaAtiva(tenantA, conversaA)).toBe(true);
    expect(await encerrarPausa(tenantA, { conversaId: conversaA, usuarioId: null })).toBe(true);
    expect(await conversaTemPausaAtiva(tenantA, conversaA)).toBe(false);
    expect(await inserirPausa(tenantA, pausa)).toBe(true);

    const [{ total }] = await prisma.$queryRaw`
      SELECT count(*)::int AS total FROM modulo_atendimento.pausas_bot
      WHERE tenant_id = ${tenantA}::uuid AND conversa_id = ${conversaA}::uuid
    `;

    expect(total).toBe(DUAS);
  });

  it('CHECK: motivo fora da lista é recusado', async () => {
    await expect(
      inserirPausa(tenantA, { conversaId: conversaA, mensagemId: null, motivo: 'qualquer' }),
    ).rejects.toThrow();
  });

  it('RLS: o tenant B não vê nem grava pausa na conversa do A', async () => {
    await inserirPausa(tenantA, { conversaId: conversaA, mensagemId: null, motivo: 'eco' });

    expect(await conversaTemPausaAtiva(tenantB, conversaA)).toBe(false);

    const vistas = await getTenantClient(
      tenantB,
      (tx) => tx.$queryRaw`SELECT id FROM modulo_atendimento.pausas_bot`,
    );

    expect(vistas).toHaveLength(0);

    // A FK composta não acha a conversa do A no tenant B.
    await expect(
      inserirPausa(tenantB, { conversaId: conversaA, mensagemId: null, motivo: 'eco' }),
    ).rejects.toThrow();
  });

  it('sinais: conta só as rodadas entregues em cada janela e lê os textos', async () => {
    await rodada({ segundosAtras: RECENTE });
    await rodada({ segundosAtras: JANELA_CURTA + JANELA_CURTA });
    await rodada({ segundosAtras: JANELA_LONGA + JANELA_LONGA });
    await rodada({ entrega: 'rascunho', segundosAtras: RECENTE });
    await mensagem({ direcao: 'saida', tipoEnvio: 'ia', texto: 'Resposta do bot' });

    const sinais = await lerSinaisDeLoop(tenantA, {
      conversaId: conversaA,
      janelaCurtaSegundos: JANELA_CURTA,
      janelaLongaSegundos: JANELA_LONGA,
      respostasComparadas: COMPARADAS,
      entradasComparadas: COMPARADAS,
    });

    expect(sinais).toMatchObject({ respostasNaJanelaCurta: UMA, respostasNaJanelaLonga: DUAS });
    expect(sinais.ultimasRespostasDoBot).toEqual(['Resposta do bot']);
    expect(sinais.entradasRecentes.length).toBeGreaterThan(0);
  });

  it('plano B: a mensagem padrão é reservada uma vez por conversa no período', async () => {
    const primeira = await rodada({ entrega: 'nenhuma', motivo: 'sem_ia' });
    const segunda = await rodada({ entrega: 'nenhuma', motivo: 'ia_falhou' });
    const pedido = { conversaId: conversaA, texto: 'padrão', periodoSegundos: PERIODO };

    expect(await reservarAvisoSemIA(tenantA, { ...pedido, rodadaId: primeira })).toBe(true);
    expect(await reservarAvisoSemIA(tenantA, { ...pedido, rodadaId: primeira })).toBe(false);
    expect(await reservarAvisoSemIA(tenantA, { ...pedido, rodadaId: segunda })).toBe(false);
  });

  it('plano B: fora do período, outra rodada pode avisar de novo', async () => {
    const antiga = await rodada({ entrega: 'nenhuma', motivo: 'sem_ia', segundosAtras: PERIODO });
    const nova = await rodada({ entrega: 'nenhuma', motivo: 'sem_ia' });
    const pedido = { conversaId: conversaA, texto: 'padrão', periodoSegundos: PERIODO };

    await prisma.$executeRaw`
      UPDATE modulo_atendimento.rodadas_bot SET resposta = 'padrão'
      WHERE tenant_id = ${tenantA}::uuid AND id = ${antiga}::uuid
    `;

    expect(await reservarAvisoSemIA(tenantA, { ...pedido, rodadaId: nova })).toBe(true);
  });

  it('excluir a conversa leva as pausas (retenção)', async () => {
    const conversa = await novaConversa();

    await inserirPausa(tenantA, { conversaId: conversa, mensagemId: null, motivo: 'repeticao' });

    await prisma.$executeRaw`
      DELETE FROM modulo_atendimento.conversas
      WHERE tenant_id = ${tenantA}::uuid AND id = ${conversa}::uuid
    `;

    const [{ total }] = await prisma.$queryRaw`
      SELECT count(*)::int AS total FROM modulo_atendimento.pausas_bot
      WHERE tenant_id = ${tenantA}::uuid AND conversa_id = ${conversa}::uuid
    `;

    expect(total).toBe(0);
  });
});
