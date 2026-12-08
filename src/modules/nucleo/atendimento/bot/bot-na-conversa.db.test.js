import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient } from '#core/db/tenantClient.js';

import { MODULO_ATENDIMENTO } from '../constants.js';
import {
  devolverConversaAoBot,
  encerrarPausasVencidas,
  encerrarPausaVencida,
  lerBotDaConversa,
  pausarBotNaConversa,
} from './adapters/bot-na-conversa.repository.js';
import { lerSituacaoDaRodada } from './adapters/rodadas.repository.js';

/**
 * S1-D07 contra o Postgres (migration 0083): o "humano na conversa" conta só depois da última
 * devolução ao bot (T6 no banco), devolver zera o transbordo pendente e encerra a pausa, a pausa
 * usa o modo `desativado` com prazo e volta ao modo de antes quando vence, e os CHECKs seguram o
 * estado da pausa; a varredura do worker encerra só as pausas vencidas.
 *
 * GRAVA no banco de `DATABASE_URL` (tenant SMOKE, apagado no fim): só roda com
 * `CRM_DB_TESTS=1`. Exige as migrations 0070 a 0077, 0082, 0083 e 0086.
 */

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const LIMITE_ALEATORIO = 1_000_000_000;
const UMA = 1;
const MINUTOS = 30;

rodar('Bot na conversa (S1-D07) no banco (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenant = randomUUID();
  const numero = `97${randomInt(LIMITE_ALEATORIO)}1`;
  let canal = '';
  let contato = '';
  let conversa = '';
  let sequencia = 0;

  /** Grava uma mensagem na conversa. */
  const mensagem = async ({ direcao = 'entrada', tipoEnvio = null, texto = 'Oi' } = {}) =>
    (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.mensagens
          (tenant_id, conversa_id, canal_id, direcao, tipo, tipo_envio, conteudo, external_id)
        VALUES (${tenant}::uuid, ${conversa}::uuid, ${canal}::uuid, ${direcao}, 'texto',
                ${tipoEnvio}, ${texto},
                ${`wamid.SMOKE.D07.${(sequencia += UMA)}.${randomInt(LIMITE_ALEATORIO)}`})
        RETURNING id::text
      `
    )[0].id;

  /** Uma rodada decidida (para uma mensagem nova do cliente). */
  const rodada = async (decisao) => {
    const mensagemId = await mensagem();

    await prisma.$executeRaw`
      INSERT INTO modulo_atendimento.rodadas_bot
        (tenant_id, conversa_id, mensagem_id, estado, decisao, motivo, entrega)
      VALUES (${tenant}::uuid, ${conversa}::uuid, ${mensagemId}::uuid, 'concluida', ${decisao},
              'decisao_do_modelo', 'nenhuma')
    `;
  };

  /** A situação da rodada para uma mensagem nova do cliente. */
  const situacaoDeNovaEntrada = async () => lerSituacaoDaRodada(tenant, await mensagem());

  const devolver = () => devolverConversaAoBot(tenant, { conversaId: conversa, usuarioId: null });

  beforeAll(async () => {
    await prisma.tenant.create({
      data: {
        id: tenant,
        nome: 'SMOKE D07',
        subdomain: `smoke-d07-${tenant.slice(0, TAMANHO_SUFIXO)}`,
      },
    });

    await prisma.tenantModule.create({ data: { tenantId: tenant, moduleKey: MODULO_ATENDIMENTO } });

    canal = (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id, estado)
        VALUES (${tenant}::uuid, 'whatsapp', 'Canal do D07', ${numero}, 'ativo')
        RETURNING id::text
      `
    )[0].id;

    contato = (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.contatos_canal (tenant_id, canal_id, identificador_externo)
        VALUES (${tenant}::uuid, ${canal}::uuid, '5511911117777')
        RETURNING id::text
      `
    )[0].id;
  });

  beforeEach(async () => {
    // Conversa nova a cada teste; a anterior fica resolvida (uma não resolvida por contato).
    await prisma.$executeRaw`
      UPDATE modulo_atendimento.conversas SET status = 'resolvida'
      WHERE tenant_id = ${tenant}::uuid
    `;

    conversa = (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.conversas
          (tenant_id, canal_id, contato_id, modo_ia, janela_24h_expira_em)
        VALUES (${tenant}::uuid, ${canal}::uuid, ${contato}::uuid, 'autopilot',
                now() + interval '24 hours')
        RETURNING id::text
      `
    )[0].id;
  });

  afterAll(async () => {
    await prisma.tenant.deleteMany({ where: { id: tenant } });
    vi.restoreAllMocks();
    await encerrarCache();
  });

  it('T6: resposta manual cala o bot; devolver desfaz; nova resposta manual cala de novo', async () => {
    await mensagem({ direcao: 'saida', tipoEnvio: 'ia' });

    expect((await situacaoDeNovaEntrada()).ultimaSaidaManual).toBe(false);

    await mensagem({ direcao: 'saida', tipoEnvio: 'manual' });

    expect((await situacaoDeNovaEntrada()).ultimaSaidaManual).toBe(true);
    expect(await devolver()).toBe(true);
    expect((await situacaoDeNovaEntrada()).ultimaSaidaManual).toBe(false);

    // A saída da IA (rascunho aprovado) e a automática não contam.
    await mensagem({ direcao: 'saida', tipoEnvio: 'ia' });
    await mensagem({ direcao: 'saida', tipoEnvio: 'automacao' });

    expect((await situacaoDeNovaEntrada()).ultimaSaidaManual).toBe(false);

    await mensagem({ direcao: 'saida', tipoEnvio: 'manual' });

    expect((await situacaoDeNovaEntrada()).ultimaSaidaManual).toBe(true);
  });

  it('transbordo pendente cala até devolver; a rodada antiga transbordada não conta mais', async () => {
    await rodada('transbordar');

    await prisma.$executeRaw`
      UPDATE modulo_atendimento.conversas
      SET aguardando_humano_desde = CURRENT_TIMESTAMP, transbordo_gatilho = 'regra',
          transbordo_motivo = 'decisao_do_modelo'
      WHERE tenant_id = ${tenant}::uuid AND id = ${conversa}::uuid
    `;

    expect((await situacaoDeNovaEntrada()).transbordoPendente).toBe(true);
    expect(await devolver()).toBe(true);

    const depois = await situacaoDeNovaEntrada();

    expect(depois.transbordoPendente).toBe(false);
    expect(depois.ultimaDecisao).toBe('transbordar');

    const estado = await lerBotDaConversa(tenant, conversa);

    expect(estado).toMatchObject({ aguardandoHumano: false, transbordoPendente: false });
    expect(estado?.devolvidoEm).not.toBeNull();

    // Rodada depois da devolução que transbordou cala de novo, mesmo sem a coluna.
    await rodada('transbordar');

    expect((await situacaoDeNovaEntrada()).transbordoPendente).toBe(true);
  });

  it('pausa: modo `desativado` com prazo; vencida vale o modo de antes e é encerrada', async () => {
    expect(
      await pausarBotNaConversa(tenant, {
        conversaId: conversa,
        usuarioId: null,
        minutos: MINUTOS,
      }),
    ).toBe(true);

    expect((await situacaoDeNovaEntrada()).conversa.modoIa).toBe('desativado');
    expect(await lerBotDaConversa(tenant, conversa)).toMatchObject({ modoIa: 'desativado' });

    // Pausar de novo troca o prazo e mantém o modo de antes.
    expect(
      await pausarBotNaConversa(tenant, {
        conversaId: conversa,
        usuarioId: null,
        minutos: MINUTOS,
      }),
    ).toBe(true);

    await prisma.$executeRaw`
      UPDATE modulo_atendimento.conversas
      SET bot_pausado_ate = CURRENT_TIMESTAMP - interval '1 minute'
      WHERE tenant_id = ${tenant}::uuid AND id = ${conversa}::uuid
    `;

    expect((await situacaoDeNovaEntrada()).conversa.modoIa).toBe('autopilot');
    expect((await lerBotDaConversa(tenant, conversa))?.pausadoAte).toBeNull();
    expect(await encerrarPausaVencida(tenant, conversa)).toBe(true);
    expect(await encerrarPausaVencida(tenant, conversa)).toBe(false);

    const [linha] = await prisma.$queryRaw`
      SELECT modo_ia, modo_ia_antes_da_pausa, bot_pausado_ate FROM modulo_atendimento.conversas
      WHERE tenant_id = ${tenant}::uuid AND id = ${conversa}::uuid
    `;

    expect(linha).toEqual({
      modo_ia: 'autopilot',
      modo_ia_antes_da_pausa: null,
      bot_pausado_ate: null,
    });
  });

  it('devolver encerra a pausa com prazo e volta o modo de antes', async () => {
    await prisma.$executeRaw`
      UPDATE modulo_atendimento.conversas SET modo_ia = 'shadow'
      WHERE tenant_id = ${tenant}::uuid AND id = ${conversa}::uuid
    `;

    await pausarBotNaConversa(tenant, { conversaId: conversa, usuarioId: null, minutos: MINUTOS });

    expect(await devolver()).toBe(true);

    expect(await lerBotDaConversa(tenant, conversa)).toMatchObject({
      modoIa: 'shadow',
      pausadoAte: null,
    });
  });

  it('não pausa `desativado` sem prazo nem conversa resolvida; CHECK da pausa', async () => {
    await prisma.$executeRaw`
      UPDATE modulo_atendimento.conversas SET modo_ia = 'desativado'
      WHERE tenant_id = ${tenant}::uuid AND id = ${conversa}::uuid
    `;

    expect(
      await pausarBotNaConversa(tenant, {
        conversaId: conversa,
        usuarioId: null,
        minutos: MINUTOS,
      }),
    ).toBe(false);

    await expect(prisma.$executeRaw`
      UPDATE modulo_atendimento.conversas SET bot_pausado_ate = CURRENT_TIMESTAMP
      WHERE tenant_id = ${tenant}::uuid AND id = ${conversa}::uuid
    `).rejects.toThrow();

    await prisma.$executeRaw`
      UPDATE modulo_atendimento.conversas SET modo_ia = 'autopilot', status = 'resolvida'
      WHERE tenant_id = ${tenant}::uuid AND id = ${conversa}::uuid
    `;

    expect(
      await pausarBotNaConversa(tenant, {
        conversaId: conversa,
        usuarioId: null,
        minutos: MINUTOS,
      }),
    ).toBe(false);

    expect(await devolver()).toBe(false);
  });

  it('varredura do worker: encerra só a pausa vencida, uma vez', async () => {
    await pausarBotNaConversa(tenant, { conversaId: conversa, usuarioId: null, minutos: MINUTOS });

    // Em vigor: nada muda.
    await expect(encerrarPausasVencidas(tenant, MINUTOS)).resolves.toEqual([]);

    await prisma.$executeRaw`
      UPDATE modulo_atendimento.conversas
      SET bot_pausado_ate = CURRENT_TIMESTAMP - interval '1 minute'
      WHERE tenant_id = ${tenant}::uuid AND id = ${conversa}::uuid
    `;

    await expect(encerrarPausasVencidas(tenant, MINUTOS)).resolves.toEqual([conversa]);
    await expect(encerrarPausasVencidas(tenant, MINUTOS)).resolves.toEqual([]);

    expect(await lerBotDaConversa(tenant, conversa)).toMatchObject({
      modoIa: 'autopilot',
      pausadoAte: null,
    });
  });
});
