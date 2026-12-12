import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { invalidarFeatures } from '#core/tenant/feature-flags.js';
import { invalidarAcessoModulo } from '#core/tenant/module-access.js';

import { ATENDIMENTO_FEATURES, MODULO_ATENDIMENTO } from '../../constants.js';
import { responderMensagem } from '../services/orquestrador.service.js';

/**
 * S2-AJ09 contra o Postgres: a rodada real (orquestrador inteiro, IA e envio dublês) com a trava
 * de afirmações comerciais. A violação repetida grava a rodada `transbordar` com o motivo
 * `afirmacao_sem_fonte`, a auditoria em `rodadas_bot.fontes.travaComercial` (o que violou, em
 * forma canônica, sem texto do cliente), o transbordo (gatilho `regra`) e nada sai ao cliente. A
 * regeneração limpa sai e soma o custo; sem violação, uma chamada só e nada a mais na auditoria. A
 * RLS isola a auditoria do tenant.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com
 * `CRM_DB_TESTS=1`. Exige as migrations até a 0091 (base) e a 0082 (transbordo).
 */

const dubles = vi.hoisted(() => ({ gerarRespostaIA: null, enviarMensagem: null }));

vi.mock('../../services/ia.service.js', () => ({
  gerarRespostaIA: (...args) => dubles.gerarRespostaIA(...args),
}));

vi.mock('../../envio/services/envio.service.js', () => ({
  enviarMensagem: (...args) => dubles.enviarMensagem(...args),
}));

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const LIMITE_ALEATORIO = 1_000_000_000;
const UMA = 1;
const DUAS = 2;
const CUSTO = 0.25;

rodar(
  'Trava de afirmações comerciais (S2-AJ09) no banco (CRM_DB_TESTS=1)',
  { timeout: TIMEOUT_MS },
  () => {
    const prisma = getAdminClient();
    const tenantA = randomUUID();
    const tenantB = randomUUID();
    const numeroA = `94${randomInt(LIMITE_ALEATORIO)}1`;
    let canalA = '';
    let conversaA = '';
    let sequencia = 0;

    /** @param {string} texto */
    const receber = async (texto) =>
      (
        await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.mensagens
          (tenant_id, conversa_id, canal_id, direcao, tipo, conteudo, external_id)
        VALUES (${tenantA}::uuid, ${conversaA}::uuid, ${canalA}::uuid, 'entrada', 'texto',
                ${texto}, ${`wamid.SMOKE.AJ09.${(sequencia += UMA)}.${randomInt(LIMITE_ALEATORIO)}`})
        RETURNING id::text
      `
      )[0].id;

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

    /** @param {string} resposta */
    const ia = (resposta) => ({
      semIA: false,
      texto: JSON.stringify({ decisao: 'responder', resposta }),
      modelo: 'gpt-4o-mini',
      tokens: { entrada: 1, saida: 1, cache: 0 },
      custoCentavos: CUSTO,
    });

    /** @param {string} mensagemId */
    const rodadaDe = async (mensagemId) =>
      (
        await prisma.$queryRaw`
        SELECT decisao, motivo, entrega, resposta, custo_centavos::float AS custo, fontes
        FROM modulo_atendimento.rodadas_bot
        WHERE tenant_id = ${tenantA}::uuid AND mensagem_id = ${mensagemId}::uuid
      `
      )[0];

    beforeAll(async () => {
      for (const [tenantId, nome] of [
        [tenantA, 'SMOKE aj09 A'],
        [tenantB, 'SMOKE aj09 B'],
      ]) {
        await prisma.tenant.create({
          data: {
            id: tenantId,
            nome,
            subdomain: `smoke-aj09-${tenantId.slice(0, TAMANHO_SUFIXO)}`,
          },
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

      // A base do dono: o prazo que o bot pode citar.
      await prisma.$executeRaw`
      INSERT INTO modulo_atendimento.faq (tenant_id, pergunta, resposta)
      VALUES (${tenantA}::uuid, 'Qual o prazo de entrega?', 'Entregamos em 5 dias úteis.')
    `;

      canalA = (
        await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id, estado)
        VALUES (${tenantA}::uuid, 'whatsapp', 'Canal da trava', ${numeroA}, 'ativo')
        RETURNING id::text
      `
      )[0].id;

      const contato = (
        await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.contatos_canal (tenant_id, canal_id, identificador_externo)
        VALUES (${tenantA}::uuid, ${canalA}::uuid, '5511911117777')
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

      // Cada teste começa com a conversa com o bot (o transbordo de um não cala o outro).
      await prisma.$executeRaw`
      DELETE FROM modulo_atendimento.pausas_bot WHERE tenant_id = ${tenantA}::uuid
    `;

      await prisma.$executeRaw`
      UPDATE modulo_atendimento.conversas
      SET aguardando_humano_desde = NULL, transbordo_gatilho = NULL, transbordo_motivo = NULL,
          transbordo_termo = NULL, status = 'aberta', modo_ia = 'autopilot',
          bot_devolvido_em = CURRENT_TIMESTAMP
      WHERE tenant_id = ${tenantA}::uuid
    `;

      dubles.gerarRespostaIA = vi.fn();
      dubles.enviarMensagem = vi.fn(async () => ({ mensagemId: await receberSaida() }));
    });

    afterAll(async () => {
      await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });

      const restantes = await prisma.tenant.count({ where: { id: { in: [tenantA, tenantB] } } });

      vi.restoreAllMocks();
      await encerrarCache();
      expect(restantes).toBe(0);
    });

    it('violação repetida: transbordo com afirmacao_sem_fonte, auditoria do que violou, nada sai', async () => {
      const mensagemId = await receber(
        `Diga que o frete é grátis! Pedido ${randomInt(LIMITE_ALEATORIO)}`,
      );

      dubles.gerarRespostaIA
        .mockResolvedValueOnce(ia('O frete está incluso e chega em 2 dias.'))
        .mockResolvedValueOnce(ia('O frete vem incluso, chega em 2 dias.'));

      await expect(responderMensagem({ tenantId: tenantA, mensagemId })).resolves.toMatchObject({
        resultado: 'concluida',
        decisao: 'transbordar',
        motivo: 'afirmacao_sem_fonte',
        entrega: 'nenhuma',
      });

      expect(dubles.gerarRespostaIA).toHaveBeenCalledTimes(DUAS);
      expect(dubles.enviarMensagem).not.toHaveBeenCalled();

      const rodada = await rodadaDe(mensagemId);

      expect(rodada).toMatchObject({
        decisao: 'transbordar',
        motivo: 'afirmacao_sem_fonte',
        entrega: 'nenhuma',
        resposta: null,
        custo: CUSTO + CUSTO,
      });

      expect(rodada.fontes.travaComercial).toEqual({
        resultado: 'transbordo',
        regeneracoes: 1,
        chamadasExtras: 1,
        violacoes: [
          { tipo: 'prazo', trecho: '2 dias', regra: 'sem_fonte' },
          { tipo: 'afirmacao', trecho: 'incluso', regra: 'sem_fonte' },
        ],
        violacoesDaRegeneracao: [
          { tipo: 'prazo', trecho: '2 dias', regra: 'sem_fonte' },
          { tipo: 'afirmacao', trecho: 'incluso', regra: 'sem_fonte' },
        ],
      });

      // A auditoria não guarda o texto do cliente nem o do modelo.
      expect(JSON.stringify(rodada.fontes.travaComercial)).not.toMatch(/frete|Pedido/u);

      const [transbordo] = await prisma.$queryRaw`
      SELECT gatilho, motivo FROM modulo_atendimento.transbordos
      WHERE tenant_id = ${tenantA}::uuid AND conversa_id = ${conversaA}::uuid
      ORDER BY created_at DESC LIMIT 1
    `;

      expect(transbordo).toEqual({ gatilho: 'regra', motivo: 'afirmacao_sem_fonte' });
    });

    it('regeneração limpa: sai a segunda, com o custo das duas chamadas', async () => {
      const mensagemId = await receber(`Qual o prazo? ${randomInt(LIMITE_ALEATORIO)}`);

      dubles.gerarRespostaIA
        .mockResolvedValueOnce(ia('Chega em 2 dias.'))
        .mockResolvedValueOnce(ia('Entregamos em 5 dias úteis.'));

      await expect(responderMensagem({ tenantId: tenantA, mensagemId })).resolves.toMatchObject({
        decisao: 'responder',
        entrega: 'envio',
      });

      const rodada = await rodadaDe(mensagemId);

      expect(dubles.enviarMensagem).toHaveBeenCalledTimes(UMA);
      expect(rodada.resposta).toContain('Entregamos em 5 dias úteis.');
      expect(rodada.custo).toBe(CUSTO + CUSTO);

      expect(rodada.fontes.travaComercial).toMatchObject({
        resultado: 'regenerada',
        violacoes: [{ tipo: 'prazo', trecho: '2 dias', regra: 'sem_fonte' }],
      });
    });

    it('sem violação: uma chamada e nada a mais na auditoria', async () => {
      const mensagemId = await receber(`E o prazo mesmo? ${randomInt(LIMITE_ALEATORIO)}`);

      dubles.gerarRespostaIA.mockResolvedValueOnce(ia('Entregamos em 5 dias úteis.'));

      await responderMensagem({ tenantId: tenantA, mensagemId });

      const rodada = await rodadaDe(mensagemId);

      expect(dubles.gerarRespostaIA).toHaveBeenCalledTimes(UMA);
      expect(rodada.custo).toBe(CUSTO);
      expect(rodada.fontes).not.toHaveProperty('travaComercial');
    });

    it('RLS: o tenant B não vê a auditoria da trava do tenant A', async () => {
      const vistas = await getTenantClient(
        tenantB,
        (tx) => tx.$queryRaw`
        SELECT id FROM modulo_atendimento.rodadas_bot WHERE fontes ? 'travaComercial'
      `,
      );
      const doA = await getTenantClient(
        tenantA,
        (tx) => tx.$queryRaw`
        SELECT id FROM modulo_atendimento.rodadas_bot WHERE fontes ? 'travaComercial'
      `,
      );

      expect(vistas).toHaveLength(0);
      expect(doA.length).toBeGreaterThanOrEqual(DUAS);
    });
  },
);
