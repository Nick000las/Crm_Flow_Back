import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { invalidarFeatures } from '#core/tenant/feature-flags.js';
import { invalidarAcessoModulo } from '#core/tenant/module-access.js';

import { ATENDIMENTO_FEATURES, MODULO_ATENDIMENTO } from '../constants.js';
import {
  lerSituacaoDaRodada,
  liberarRodada,
  registrarDecisao,
  tomarRodada,
} from './adapters/rodadas.repository.js';
import { responderMensagem } from './services/orquestrador.service.js';

/**
 * S1-C01 contra o Postgres: a rodada do bot (`rodadas_bot`, 0077) é uma por mensagem
 * recebida, a posse é única mesmo em paralelo, quem perdeu a posse não grava, a RLS isola o
 * tenant e o mesmo job rodando várias vezes (em sequência e em paralelo) chama o envio UMA
 * vez. A IA e o envio são dublês (nada vai ao provedor nem à Meta).
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com
 * `CRM_DB_TESTS=1`. Exige as migrations 0070 a 0077 e 0091, 0092.
 */

const dubles = vi.hoisted(() => ({ gerarRespostaIA: null, enviarMensagem: null }));

vi.mock('../services/ia.service.js', () => ({
  gerarRespostaIA: (...args) => dubles.gerarRespostaIA(...args),
}));

vi.mock('../envio/services/envio.service.js', () => ({
  enviarMensagem: (...args) => dubles.enviarMensagem(...args),
}));

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const LIMITE_ALEATORIO = 1_000_000_000;
const POSSE_S = 120;
const UMA = 1;
const DUAS = 2;
const EXECUCOES_PARALELAS = 5;
const CUSTO = 0.0123;

rodar('Rodadas do bot (S1-C01) no banco (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const numeroA = `95${randomInt(LIMITE_ALEATORIO)}1`;
  let canalA = '';
  let conversaA = '';
  let sequencia = 0;

  /** Grava uma mensagem recebida na conversa A. */
  const receber = async (texto = 'Qual o horário?') =>
    (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.mensagens
          (tenant_id, conversa_id, canal_id, direcao, tipo, conteudo, external_id)
        VALUES (${tenantA}::uuid, ${conversaA}::uuid, ${canalA}::uuid, 'entrada', 'texto',
                ${texto}, ${`wamid.SMOKE.BOT.${(sequencia += UMA)}.${randomInt(LIMITE_ALEATORIO)}`})
        RETURNING id::text
      `
    )[0].id;

  const tomar = (mensagemId) =>
    tomarRodada(tenantA, { conversaId: conversaA, mensagemId, posseSegundos: POSSE_S });

  const decisao = (posse, extra = {}) => ({
    rodadaId: posse.id,
    tentativas: posse.tentativas,
    estado: 'concluida',
    modoIa: 'autopilot',
    decisao: 'transbordar',
    motivo: 'resposta_invalida',
    entrega: 'nenhuma',
    resposta: null,
    contextoVersao: 'v1',
    modelo: 'gpt-4o-mini',
    custoCentavos: CUSTO,
    ...extra,
  });

  const rodadasDe = (mensagemId) =>
    prisma.$queryRaw`
      SELECT estado, decisao, entrega, tentativas, resposta_mensagem_id::text AS saida
      FROM modulo_atendimento.rodadas_bot
      WHERE tenant_id = ${tenantA}::uuid AND mensagem_id = ${mensagemId}::uuid
    `;

  beforeAll(async () => {
    for (const [tenantId, nome] of [
      [tenantA, 'SMOKE bot A'],
      [tenantB, 'SMOKE bot B'],
    ]) {
      await prisma.tenant.create({
        data: { id: tenantId, nome, subdomain: `smoke-bot-${tenantId.slice(0, TAMANHO_SUFIXO)}` },
      });

      await prisma.tenantModule.create({ data: { tenantId, moduleKey: MODULO_ATENDIMENTO } });

      for (const featureKey of [ATENDIMENTO_FEATURES.CANAL_WHATSAPP, ATENDIMENTO_FEATURES.IA]) {
        await prisma.tenantModuleFeature.create({
          data: { tenantId, moduleKey: MODULO_ATENDIMENTO, featureKey },
        });
      }

      await invalidarFeatures(tenantId);
      await invalidarAcessoModulo(tenantId);
    }

    await prisma.$executeRaw`
      INSERT INTO modulo_atendimento.config_bot (tenant_id, ligado) VALUES (${tenantA}::uuid, TRUE)
    `;

    canalA = (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id, estado)
        VALUES (${tenantA}::uuid, 'whatsapp', 'Canal do bot', ${numeroA}, 'ativo')
        RETURNING id::text
      `
    )[0].id;

    const contato = (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.contatos_canal (tenant_id, canal_id, identificador_externo)
        VALUES (${tenantA}::uuid, ${canalA}::uuid, '5511911115555')
        RETURNING id::text
      `
    )[0].id;

    conversaA = (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.conversas
          (tenant_id, canal_id, contato_id, modo_ia, janela_24h_expira_em)
        VALUES (${tenantA}::uuid, ${canalA}::uuid, ${contato}::uuid, 'autopilot',
                now() + interval '24 hours')
        RETURNING id::text
      `
    )[0].id;
  });

  beforeEach(async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    // Rodada anterior da conversa não deixa o bot calado entre os testes.
    await prisma.$executeRaw`
      DELETE FROM modulo_atendimento.rodadas_bot WHERE tenant_id = ${tenantA}::uuid
    `;

    // Nem a pausa do anti-loop do S1-C11 (0086): os testes repetem a mesma pergunta.
    await prisma.$executeRaw`
      DELETE FROM modulo_atendimento.pausas_bot WHERE tenant_id = ${tenantA}::uuid
    `;

    // Nem o transbordo pendente do S1-D04 (0082), que agora fica na conversa. A conversa volta
    // aberta, em autopilot e devolvida ao bot (a resposta manual de um teste não cala o outro).
    await prisma.$executeRaw`
      UPDATE modulo_atendimento.conversas
      SET aguardando_humano_desde = NULL, transbordo_gatilho = NULL, transbordo_motivo = NULL,
          transbordo_termo = NULL, status = 'aberta', modo_ia = 'autopilot',
          bot_devolvido_em = CURRENT_TIMESTAMP
      WHERE tenant_id = ${tenantA}::uuid
    `;

    dubles.gerarRespostaIA = vi.fn(async () => ({
      semIA: false,
      texto: '{"decisao":"responder","resposta":"Das 9h às 18h."}',
      modelo: 'gpt-4o-mini',
      tokens: { entrada: 1, saida: 1, cache: 0 },
      custoCentavos: 0,
    }));

    dubles.enviarMensagem = vi.fn(async () => ({ mensagemId: await receberSaida() }));
  });

  /** O envio dublê grava uma saída de verdade (para a FK `resposta_mensagem_id`). */
  const receberSaida = async () =>
    (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.mensagens
          (tenant_id, conversa_id, canal_id, direcao, tipo, tipo_envio, conteudo)
        VALUES (${tenantA}::uuid, ${conversaA}::uuid, ${canalA}::uuid, 'saida', 'texto', 'ia', 'x')
        RETURNING id::text
      `
    )[0].id;

  afterAll(async () => {
    await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });

    const restantes = await prisma.tenant.count({ where: { id: { in: [tenantA, tenantB] } } });

    vi.restoreAllMocks();
    await encerrarCache();
    expect(restantes).toBe(0);
  });

  it('uma rodada por mensagem: a segunda tomada não abre outra', async () => {
    const mensagemId = await receber();

    expect(await tomar(mensagemId)).toMatchObject({ tentativas: UMA });
    expect(await tomar(mensagemId)).toBeNull();
    expect(await rodadasDe(mensagemId)).toHaveLength(UMA);
  });

  it('em paralelo, só uma execução fica com a posse', async () => {
    const mensagemId = await receber();
    const posses = await Promise.all(
      Array.from({ length: EXECUCOES_PARALELAS }, () => tomar(mensagemId)),
    );

    expect(posses.filter(Boolean)).toHaveLength(UMA);
  });

  it('posse solta retoma na hora; a posse antiga não grava mais', async () => {
    const mensagemId = await receber();
    const primeira = await tomar(mensagemId);

    expect(
      await liberarRodada(tenantA, { rodadaId: primeira.id, tentativas: primeira.tentativas }),
    ).toBe(true);

    const segunda = await tomar(mensagemId);

    expect(segunda).toMatchObject({ id: primeira.id, tentativas: DUAS });
    expect(await registrarDecisao(tenantA, decisao(primeira))).toBe(false);
    expect(await registrarDecisao(tenantA, decisao(segunda))).toBe(true);
    expect(await tomar(mensagemId)).toBeNull();
  });

  it('posse vencida pelo prazo é retomada', async () => {
    const mensagemId = await receber();

    await tomar(mensagemId);

    await prisma.$executeRaw`
      UPDATE modulo_atendimento.rodadas_bot
      SET tentativa_em = CURRENT_TIMESTAMP - make_interval(secs => ${POSSE_S + POSSE_S})
      WHERE tenant_id = ${tenantA}::uuid AND mensagem_id = ${mensagemId}::uuid
    `;

    expect(await tomar(mensagemId)).toMatchObject({ tentativas: DUAS });
  });

  it('CHECK: decisão fora da lista é recusada', async () => {
    const mensagemId = await receber();
    const posse = await tomar(mensagemId);

    await expect(
      registrarDecisao(tenantA, decisao(posse, { decisao: 'vender' })),
    ).rejects.toThrow();
  });

  it('RLS: o tenant B não vê nem toma a rodada do A', async () => {
    const mensagemId = await receber();

    await tomar(mensagemId);

    const vistas = await getTenantClient(
      tenantB,
      (tx) => tx.$queryRaw`SELECT id FROM modulo_atendimento.rodadas_bot`,
    );

    expect(vistas).toHaveLength(0);
    expect(await lerSituacaoDaRodada(tenantB, mensagemId)).toBeNull();
  });

  it('transbordo deixa o bot calado na conversa (a mensagem seguinte não abre rodada)', async () => {
    const primeira = await receber();

    dubles.gerarRespostaIA.mockResolvedValueOnce({
      semIA: false,
      texto: '{"decisao":"transbordar"}',
      modelo: 'gpt-4o-mini',
      custoCentavos: 0,
    });

    await expect(
      responderMensagem({ tenantId: tenantA, mensagemId: primeira }),
    ).resolves.toMatchObject({
      decisao: 'transbordar',
    });

    const segunda = await receber('Alô?');

    await expect(responderMensagem({ tenantId: tenantA, mensagemId: segunda })).resolves.toEqual({
      resultado: 'ignorada',
      motivo: 'conversa_com_humano',
    });
  });

  it('o mesmo job em sequência e em paralelo: um envio só, rodada concluída com a saída', async () => {
    // Texto novo: a pergunta repetida dos outros testes dispararia o anti-loop (S1-C11).
    const mensagemId = await receber('Vocês abrem no sábado?');
    const job = () => responderMensagem({ tenantId: tenantA, mensagemId });

    await Promise.all(Array.from({ length: EXECUCOES_PARALELAS }, job));
    await job();

    expect(dubles.enviarMensagem).toHaveBeenCalledTimes(UMA);
    expect(dubles.gerarRespostaIA).toHaveBeenCalledTimes(UMA);

    const [rodada] = await rodadasDe(mensagemId);

    expect(rodada).toMatchObject({ estado: 'concluida', decisao: 'responder', entrega: 'envio' });
    expect(rodada.saida).not.toBeNull();
  });

  describe('a conversa saiu do bot enquanto a IA pensava: nada sai (corrida)', () => {
    /** Grava uma saída humana (o atendente respondeu). */
    const responderAMao = () =>
      prisma.$executeRaw`
        INSERT INTO modulo_atendimento.mensagens
          (tenant_id, conversa_id, canal_id, direcao, tipo, tipo_envio, conteudo)
        VALUES (${tenantA}::uuid, ${conversaA}::uuid, ${canalA}::uuid, 'saida', 'texto',
                'manual', 'Oi, aqui é a Ana')
      `;

    const mudarConversa = (sql) =>
      prisma.$executeRawUnsafe(
        `UPDATE modulo_atendimento.conversas SET ${sql} WHERE tenant_id = $1::uuid`,
        tenantA,
      );

    /** Outra rodada (de outra mensagem) pausou o bot pelo anti-loop. */
    const pausarPorLoop = async () => {
      const outra = await receber('Outra mensagem');

      await prisma.$executeRaw`
        INSERT INTO modulo_atendimento.pausas_bot (tenant_id, conversa_id, mensagem_id, motivo)
        VALUES (${tenantA}::uuid, ${conversaA}::uuid, ${outra}::uuid, 'repeticao')
      `;
    };

    const rascunhosDe = (mensagemId) =>
      prisma.$queryRaw`
        SELECT r.estado FROM modulo_atendimento.rascunhos_bot r
        JOIN modulo_atendimento.rodadas_bot rb ON rb.tenant_id = r.tenant_id AND rb.id = r.rodada_id
        WHERE rb.tenant_id = ${tenantA}::uuid AND rb.mensagem_id = ${mensagemId}::uuid
      `;

    it.each([
      ['o atendente respondeu', responderAMao],
      [
        'a conversa transbordou',
        () =>
          mudarConversa(
            `aguardando_humano_desde = now(), transbordo_gatilho = 'pedido_do_cliente',
             transbordo_motivo = 'pedido_do_cliente'`,
          ),
      ],
      ['o bot foi pausado', () => mudarConversa(`modo_ia = 'desativado'`)],
      ['o modo virou shadow', () => mudarConversa(`modo_ia = 'shadow'`)],
      ['a conversa foi resolvida', () => mudarConversa(`status = 'resolvida'`)],
      ['o anti-loop pausou', pausarPorLoop],
    ])('autopilot: %s → não envia, rodada `falhou` sem decisão', async (_caso, mudar) => {
      const mensagemId = await receber(`Tem o modelo ${randomInt(LIMITE_ALEATORIO)}?`);

      dubles.gerarRespostaIA.mockImplementationOnce(async () => {
        await mudar();

        return {
          semIA: false,
          texto: '{"decisao":"responder","resposta":"Das 9h às 18h."}',
          modelo: 'gpt-4o-mini',
          custoCentavos: 0,
        };
      });

      await expect(responderMensagem({ tenantId: tenantA, mensagemId })).resolves.toEqual({
        resultado: 'ignorada',
        motivo: 'conversa_mudou',
      });

      expect(dubles.enviarMensagem).not.toHaveBeenCalled();

      expect(await rodadasDe(mensagemId)).toEqual([
        expect.objectContaining({ estado: 'falhou', decisao: null, entrega: null, saida: null }),
      ]);
    });

    it('autopilot: transbordo com plano B e o atendente já na conversa → nenhuma mensagem', async () => {
      const mensagemId = await receber('Qual o prazo de entrega para Recife?');

      dubles.gerarRespostaIA.mockImplementationOnce(async () => {
        await responderAMao();

        return { semIA: true };
      });

      await expect(responderMensagem({ tenantId: tenantA, mensagemId })).resolves.toMatchObject({
        resultado: 'ignorada',
        motivo: 'conversa_mudou',
      });

      expect(dubles.enviarMensagem).not.toHaveBeenCalled();
    });

    it('shadow: o atendente respondeu → nenhum rascunho', async () => {
      await mudarConversa(`modo_ia = 'shadow'`);

      const mensagemId = await receber('Vocês entregam em Curitiba?');

      dubles.gerarRespostaIA.mockImplementationOnce(async () => {
        await responderAMao();

        return {
          semIA: false,
          texto: '{"decisao":"responder","resposta":"Entregamos sim."}',
          modelo: 'gpt-4o-mini',
          custoCentavos: 0,
        };
      });

      await expect(responderMensagem({ tenantId: tenantA, mensagemId })).resolves.toMatchObject({
        resultado: 'ignorada',
        motivo: 'conversa_mudou',
      });

      expect(await rascunhosDe(mensagemId)).toEqual([]);
      expect(dubles.enviarMensagem).not.toHaveBeenCalled();
    });

    it('nada mudou: a mesma rodada envia (o controle dos casos acima)', async () => {
      const mensagemId = await receber('Tem estacionamento?');

      await expect(responderMensagem({ tenantId: tenantA, mensagemId })).resolves.toMatchObject({
        resultado: 'concluida',
        decisao: 'responder',
      });

      expect(dubles.enviarMensagem).toHaveBeenCalledTimes(UMA);
    });
  });

  it('excluir a conversa leva as rodadas (retenção)', async () => {
    const mensagemId = await receber();

    await tomar(mensagemId);

    await prisma.$executeRaw`
      DELETE FROM modulo_atendimento.conversas
      WHERE tenant_id = ${tenantA}::uuid AND id = ${conversaA}::uuid
    `;

    const [{ total }] = await prisma.$queryRaw`
      SELECT count(*)::int AS total FROM modulo_atendimento.rodadas_bot
      WHERE tenant_id = ${tenantA}::uuid
    `;

    expect(total).toBe(0);
  });
});
