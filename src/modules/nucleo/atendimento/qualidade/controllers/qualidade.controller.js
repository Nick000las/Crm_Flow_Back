/**
 * @file Controller HTTP da qualidade do número (S3-D04), com a flag `atendimento.canal_whatsapp`:
 * o estado de cada canal (DONO, MASTER), verificar agora na Meta (DONO, MASTER) e a retomada
 * manual dos envios automáticos (só DONO).
 */
import { requireRole } from '#core/auth/rbac.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import {
  ATENDIMENTO_FEATURES,
  PAPEIS_DO_CADASTRO_DE_CANAIS,
} from '#modules/nucleo/atendimento/constants.js';
import { canalIdParamSchema } from '#modules/nucleo/atendimento/schemas/canais.schema.js';
import { ROLES } from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';

import {
  listarQualidadeDosCanais,
  retomarEnviosAutomaticos,
  verificarQualidadeDoCanal,
} from '../services/qualidade.service.js';

/**
 * - `GET /atendimento/canais/qualidade`: qualidade, limite, erros e pausa de cada canal.
 * - `POST /atendimento/canais/:id/qualidade/verificar`: relê na Meta (repetido em menos de 1 min
 *   devolve o gravado).
 * - `POST /atendimento/canais/:id/qualidade/retomar`: o DONO libera os envios automáticos até o
 *   nível atual (409 se não há pausa).
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDaQualidade(app) {
  const flag = exigirFeature(ATENDIMENTO_FEATURES.CANAL_WHATSAPP);
  const leitura = { preHandler: [requireRole(PAPEIS_DO_CADASTRO_DE_CANAIS), flag] };
  const dono = { preHandler: [requireRole([ROLES.DONO]), flag] };
  const url = '/atendimento/canais';

  app.get(`${url}/qualidade`, leitura, async (req, reply) => {
    const { tenantId } = req.tenantContext;

    return sendSuccess(reply, await listarQualidadeDosCanais(tenantId));
  });

  app.post(`${url}/:id/qualidade/verificar`, leitura, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const { id } = canalIdParamSchema.parse(req.params);

    return sendSuccess(reply, await verificarQualidadeDoCanal({ tenantId }, id));
  });

  app.post(`${url}/:id/qualidade/retomar`, dono, async (req, reply) => {
    const { tenantId, userId } = req.tenantContext;
    const { id } = canalIdParamSchema.parse(req.params);

    return sendSuccess(reply, await retomarEnviosAutomaticos({ tenantId, userId }, id));
  });
}
