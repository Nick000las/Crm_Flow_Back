/**
 * @file Controller HTTP dos números do atendimento (S2-H01 e S2-H02).
 */
import { requireRole } from '#core/auth/rbac.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { ATENDIMENTO_FEATURES } from '#modules/nucleo/atendimento/constants.js';
import { sendSuccess } from '#shared/http/response.js';

import { PAPEIS_DAS_METRICAS } from '../constants.js';
import { metricasQuerySchema } from '../schemas/metricas.schema.js';
import { obterMetricasDoAtendimento } from '../services/metricas.service.js';

/**
 * CONTROLLER: `GET /atendimento/metricas?de=AAAA-MM-DD&ate=AAAA-MM-DD&canalId=` (DONO e MASTER, com
 * a flag `atendimento.inbox`). Sem datas, os últimos 30 dias no fuso da empresa; no máximo 366 dias.
 * Resposta: `periodo`, `resumo`, `receitaInfluenciada`, `funil`, `tempos`, `motivosDoTransbordo`, `porDia`, `porHora`, `porCanal`.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDasMetricas(app) {
  const opcoes = {
    preHandler: [requireRole([...PAPEIS_DAS_METRICAS]), exigirFeature(ATENDIMENTO_FEATURES.INBOX)],
  };

  app.get('/atendimento/metricas', opcoes, async (req, reply) => {
    const consulta = metricasQuerySchema.parse(req.query);

    reply.header('Cache-Control', 'no-store');

    return sendSuccess(
      reply,
      await obterMetricasDoAtendimento(req.tenantContext.tenantId, consulta),
    );
  });
}
