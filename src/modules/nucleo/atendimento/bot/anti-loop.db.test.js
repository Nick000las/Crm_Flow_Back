import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient } from '#core/db/tenantClient.js';
import { invalidarFeatures } from '#core/tenant/feature-flags.js';
import { invalidarAcessoModulo } from '#core/tenant/module-access.js';

import { ATENDIMENTO_FEATURES, MODULO_ATENDIMENTO } from '../constants.js';
import {
  LIMITES_DO_LOOP,
  MOTIVO_BOT_PAUSADO_POR_LOOP,
  MOTIVOS_DO_LOOP,
} from './protecao/constants.js';
import { responderMensagem } from './services/orquestrador.service.js';

/**
 * R-24 pelo orquestrador contra o Postgres: o limite de respostas do anti-loop (SEG-15) conta
 * toda resposta do bot entregue ao cliente, venha da rodada ou do envio pelo prazo de aprovação
 * (que não abre rodada). Passado o teto numa sequência mista, a rodada seguinte transborda com o
 * motivo do limite, sem chamar a IA, e a próxima fica calada pela pausa. A IA e o envio são
 * dublês (o envio grava a saída `ia`, como o real).
 *
 * GRAVA no banco de `DATABASE_URL` (tenant SMOKE, apagado no fim): só roda com `CRM_DB_TESTS=1`.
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
const DIVIDE_AO_MEIO = 2;
const METADE = LIMITES_DO_LOOP.MAX_RESPOSTAS_NA_JANELA_CURTA / DIVIDE_AO_MEIO;

rodar(
  'Anti-loop com rodada e prazo no banco (R-24, CRM_DB_TESTS=1)',
  { timeout: TIMEOUT_MS },
  () => {
    const prisma = getAdminClient();
    const tenantId = randomUUID();
    let canalId = '';
    let conversaId = '';

    const inserir = async ({ direcao = 'entrada', texto, tipoEnvio = null }) =>
      (
        await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.mensagens
          (tenant_id, conversa_id, canal_id, direcao, tipo, tipo_envio, conteudo, external_id,
           created_at)
        VALUES (${tenantId}::uuid, ${conversaId}::uuid, ${canalId}::uuid, ${direcao}, 'texto',
                ${tipoEnvio}, ${texto}, ${`wamid.SMOKE.LOOP.${randomUUID()}`}, clock_timestamp())
        RETURNING id::text
      `
      )[0].id;

    const responder = (mensagemId) => responderMensagem({ tenantId, mensagemId });

    beforeAll(async () => {
      await prisma.tenant.create({
        data: {
          id: tenantId,
          nome: 'SMOKE anti-loop',
          subdomain: `smoke-loop-${tenantId.slice(0, TAMANHO_SUFIXO)}`,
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

      await prisma.$executeRaw`
      INSERT INTO modulo_atendimento.config_bot (tenant_id, ligado) VALUES (${tenantId}::uuid, TRUE)
    `;

      canalId = (
        await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id, estado)
        VALUES (${tenantId}::uuid, 'whatsapp', 'Canal', ${`93${randomInt(LIMITE_ALEATORIO)}1`},
                'ativo')
        RETURNING id::text
      `
      )[0].id;
    });

    beforeEach(async () => {
      vi.spyOn(console, 'info').mockImplementation(() => {});
      vi.spyOn(console, 'warn').mockImplementation(() => {});

      const contato = (
        await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.contatos_canal (tenant_id, canal_id, identificador_externo)
        VALUES (${tenantId}::uuid, ${canalId}::uuid, ${randomUUID()})
        RETURNING id::text
      `
      )[0].id;

      conversaId = (
        await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.conversas
          (tenant_id, canal_id, contato_id, modo_ia, janela_24h_expira_em)
        VALUES (${tenantId}::uuid, ${canalId}::uuid, ${contato}::uuid, 'autopilot',
                now() + interval '24 hours')
        RETURNING id::text
      `
      )[0].id;

      let resposta = 0;

      dubles.gerarRespostaIA = vi.fn(async () => ({
        semIA: false,
        texto: JSON.stringify({
          decisao: 'responder',
          resposta: `Resposta número ${(resposta += 1)} do atendimento.`,
        }),
        modelo: 'gpt-4o-mini',
        tokens: { entrada: 1, saida: 1, cache: 0 },
        custoCentavos: 0,
      }));

      dubles.enviarMensagem = vi.fn(async ({ mensagem }) => ({
        mensagemId: await inserir({ direcao: 'saida', tipoEnvio: 'ia', texto: mensagem.texto }),
      }));
    });

    afterAll(async () => {
      await prisma.tenant.deleteMany({ where: { id: tenantId } });
      vi.restoreAllMocks();
      await encerrarCache();
    });

    it('rodada + prazo passam do teto: a rodada seguinte transborda pelo limite e a próxima fica calada', async () => {
      // Metade do teto pelas rodadas (cada uma envia e grava a saída `ia`).
      for (let i = 0; i < METADE; i += 1) {
        const entrada = await inserir({ texto: `Pergunta diferente de número ${i}` });

        await expect(responder(entrada)).resolves.toMatchObject({ resultado: 'concluida' });
      }

      // A outra metade pelo prazo de aprovação: saída `ia` sem rodada (como `prazo.service`).
      for (let i = 0; i < METADE; i += 1) {
        await inserir({ direcao: 'saida', tipoEnvio: 'ia', texto: `Rascunho vencido ${i}` });
      }

      const seguinte = await inserir({ texto: 'Mais uma pergunta do cliente' });

      await expect(responder(seguinte)).resolves.toMatchObject({
        resultado: 'concluida',
        decisao: 'transbordar',
        motivo: MOTIVOS_DO_LOOP.LIMITE_DE_RESPOSTAS,
        entrega: 'nenhuma',
      });

      expect(dubles.gerarRespostaIA).toHaveBeenCalledTimes(METADE);
      expect(dubles.enviarMensagem).toHaveBeenCalledTimes(METADE);

      const proxima = await inserir({ texto: 'Alguém aí para responder?' });

      await expect(responder(proxima)).resolves.toMatchObject({
        resultado: 'ignorada',
        motivo: expect.stringMatching(
          new RegExp(`${MOTIVO_BOT_PAUSADO_POR_LOOP}|conversa_com_humano`),
        ),
      });
    });

    it('controle: só as rodadas, abaixo do teto: a rodada seguinte responde', async () => {
      for (let i = 0; i < METADE; i += 1) {
        const entrada = await inserir({ texto: `Pergunta diferente de número ${i}` });

        await expect(responder(entrada)).resolves.toMatchObject({ resultado: 'concluida' });
      }

      const seguinte = await inserir({ texto: 'Mais uma pergunta do cliente' });

      await expect(responder(seguinte)).resolves.toMatchObject({
        resultado: 'concluida',
        decisao: 'responder',
      });
    });
  },
);
