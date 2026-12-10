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
import { LIMITES_DO_LOOP, MOTIVOS_DO_LOOP } from './protecao/constants.js';
import { conferirLoop } from './services/anti-loop.service.js';

/**
 * S1-C11 e S1-C12 contra o Postgres: a pausa do anti-loop (`pausas_bot`, 0086) é uma ativa por
 * conversa, com CHECK do motivo e RLS; os sinais do loop contam as respostas do bot entregues
 * na janela, por qualquer caminho (R-24); o aviso do plano B é reservado uma vez por conversa no período.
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
const TRES = 3;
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

  /** Grava uma mensagem na conversa A, `segundosAtras` no passado. */
  const mensagem = async ({
    direcao = 'entrada',
    texto = 'Oi',
    tipoEnvio = null,
    status = 'enviado',
    segundosAtras = 0,
  } = {}) =>
    (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.mensagens
          (tenant_id, conversa_id, canal_id, direcao, tipo, tipo_envio, conteudo, external_id,
           status_entrega, created_at)
        VALUES (${tenantA}::uuid, ${conversaA}::uuid, ${canalA}::uuid, ${direcao}, 'texto',
                ${tipoEnvio}, ${texto},
                ${`wamid.SMOKE.PROT.${(sequencia += UMA)}.${randomInt(LIMITE_ALEATORIO)}`},
                ${status}, CURRENT_TIMESTAMP - make_interval(secs => ${segundosAtras}))
        RETURNING id::text
      `
    )[0].id;

  /** Resposta do bot entregue `segundosAtras` (saída `ia`), como a rodada, a aprovação e o prazo gravam. */
  const respostaDoBot = (segundosAtras = 0) =>
    mensagem({ direcao: 'saida', tipoEnvio: 'ia', texto: 'Resposta do bot', segundosAtras });

  const sinaisDaConversa = () =>
    lerSinaisDeLoop(tenantA, {
      conversaId: conversaA,
      janelaCurtaSegundos: JANELA_CURTA,
      janelaLongaSegundos: JANELA_LONGA,
      respostasComparadas: COMPARADAS,
      entradasComparadas: COMPARADAS,
    });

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

  it('sinais: contam as respostas do bot entregues em cada janela e leem os textos', async () => {
    await respostaDoBot(RECENTE);
    await respostaDoBot(JANELA_CURTA + JANELA_CURTA);
    await respostaDoBot(JANELA_LONGA + JANELA_LONGA);
    // Rodada em sombra sem envio: não é mensagem ao cliente.
    await rodada({ entrega: 'rascunho', segundosAtras: RECENTE });

    const sinais = await sinaisDaConversa();

    expect(sinais).toMatchObject({ respostasNaJanelaCurta: UMA, respostasNaJanelaLonga: DUAS });
    expect(sinais.ultimasRespostasDoBot[0]).toBe('Resposta do bot');
    expect(sinais.entradasRecentes.length).toBeGreaterThan(0);
  });

  it('R-24: rodada, rascunho aprovado e prazo contam uma vez cada; humano, automação e falha não', async () => {
    // Rodada em autopilot: a rodada aponta a mensagem que o envio gravou (conta a mensagem só).
    const daRodada = await respostaDoBot();
    const rodadaId = await rodada({ segundosAtras: 0 });

    await prisma.$executeRaw`
      UPDATE modulo_atendimento.rodadas_bot SET resposta_mensagem_id = ${daRodada}::uuid
      WHERE id = ${rodadaId}::uuid
    `;

    // Rascunho aprovado por uma pessoa e envio pelo prazo de aprovação: saída `ia`, sem rodada nova.
    await respostaDoBot();
    await respostaDoBot();

    // Não contam: atendente, automação (plano B, boas-vindas), template e envio que falhou.
    await mensagem({ direcao: 'saida', tipoEnvio: 'manual', texto: 'Oi, sou a Ana' });
    await mensagem({ direcao: 'saida', tipoEnvio: 'automacao', texto: 'Bem-vindo' });
    await mensagem({ direcao: 'saida', tipoEnvio: 'template_hsm', texto: 'Template' });
    await mensagem({ direcao: 'saida', tipoEnvio: 'ia', texto: 'Falhou', status: 'falhou' });

    const sinais = await sinaisDaConversa();

    expect(sinais).toMatchObject({ respostasNaJanelaCurta: TRES, respostasNaJanelaLonga: TRES });
  });

  it('R-24: a sequência mista rodada + prazo passa do teto e o anti-loop pausa com o motivo do limite', async () => {
    const metade = LIMITES_DO_LOOP.MAX_RESPOSTAS_NA_JANELA_CURTA / DUAS;

    for (let i = 0; i < metade; i += UMA) {
      // Rodada: a mensagem de saída e a rodada que a entregou.
      const saida = await respostaDoBot();
      const rodadaId = await rodada({ segundosAtras: 0 });

      await prisma.$executeRaw`
        UPDATE modulo_atendimento.rodadas_bot SET resposta_mensagem_id = ${saida}::uuid
        WHERE id = ${rodadaId}::uuid
      `;
    }

    const entrada = await mensagem({ texto: 'Mais uma pergunta, por favor' });

    // Só as rodadas: abaixo do teto.
    await expect(
      conferirLoop({ tenantId: tenantA, conversaId: conversaA, mensagemId: entrada, texto: 'x' }),
    ).resolves.toBeNull();

    // O prazo de aprovação enviou a outra metade (sem rodada): agora passa do teto.
    for (let i = 0; i < metade; i += UMA) {
      await respostaDoBot();
    }

    await expect(
      conferirLoop({ tenantId: tenantA, conversaId: conversaA, mensagemId: entrada, texto: 'x' }),
    ).resolves.toBe(MOTIVOS_DO_LOOP.LIMITE_DE_RESPOSTAS);

    await expect(conversaTemPausaAtiva(tenantA, conversaA)).resolves.toBe(true);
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
