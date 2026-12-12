/**
 * @file Controller HTTP dos gatilhos de etapa (S2-A09, C15 v0): a tela do dono em Atendimento →
 * Configurações → Etapas do funil.
 */
import { requireRole } from '#core/auth/rbac.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { ATENDIMENTO_FEATURES } from '#modules/nucleo/atendimento/constants.js';
import { sendSuccess } from '#shared/http/response.js';

import { PAPEIS_DOS_GATILHOS } from '../constants.js';
import { salvarGatilhosBodySchema } from '../schemas/gatilhos.schema.js';
import { obterGatilhosDeEtapa, salvarGatilhosDeEtapa } from '../services/gatilhos.service.js';

const ROTA = '/atendimento/configuracao/gatilhos-de-etapa';

/**
 * CONTROLLER (papel conferido antes da flag `atendimento.ia`):
 *
 * - `GET /atendimento/configuracao/gatilhos-de-etapa` (DONO e MASTER): funis, etapas, rotinas
 *   ativas, o que está marcado e a versão.
 * - `PUT /atendimento/configuracao/gatilhos-de-etapa` (só DONO) `{ etapas, versaoAtual? }`.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDosGatilhos(app) {
  const leitura = {
    preHandler: [requireRole([...PAPEIS_DOS_GATILHOS.LER]), exigirFeature(ATENDIMENTO_FEATURES.IA)],
  };
  const escrita = {
    preHandler: [
      requireRole([...PAPEIS_DOS_GATILHOS.GRAVAR]),
      exigirFeature(ATENDIMENTO_FEATURES.IA),
    ],
  };

  app.get(ROTA, leitura, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');

    return sendSuccess(reply, await obterGatilhosDeEtapa(req.tenantContext.tenantId));
  });

  app.put(ROTA, escrita, async (req, reply) => {
    const corpo = salvarGatilhosBodySchema.parse(req.body);
    const { tenantId, userId, role } = req.tenantContext;
    const salvo = await salvarGatilhosDeEtapa(
      { tenantId, usuarioId: userId, papel: role, origem: 'usuario' },
      /** @type {any} */ (corpo),
    );

    // Só a versão: as etapas são configuração do negócio do cliente.
    req.log.info({ versao: salvo.versao }, 'Gatilhos de etapa salvos');

    return sendSuccess(reply, salvo);
  });
}
