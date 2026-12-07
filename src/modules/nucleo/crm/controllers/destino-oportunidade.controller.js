/**
 * @file CONTROLLER: Configurações → Assistente → destino da oportunidade por ação do bot
 * (S1-B07/S1-B08, CRM-03). HTTP fino. Só DONO/MASTER (papel conferido antes da flag) e só com
 * `crm.assistente`.
 */
import { requireRole } from '#core/auth/rbac.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { sendSuccess } from '#shared/http/response.js';

import { CRM_FEATURES, PAPEIS_GESTAO } from '../constants.js';
import {
  acaoDoDestinoParamSchema,
  salvarDestinoBodySchema,
} from '../schemas/destino-oportunidade.schema.js';
import {
  listarDestinosDaOportunidade,
  removerDestinoDaOportunidade,
  salvarDestinoDaOportunidade,
} from '../services/destino-oportunidade.service.js';

/**
 * CONTROLLER: destino da oportunidade do Assistente (C3 v2, tabela da 0094).
 *
 * - `GET /crm/configuracoes/assistente/destinos`: `{ acoes: [{ acao, label, destino:
 *   { pipelineId, statusKey, valido, causa, atualizadoEm } | null }] }`.
 * - `PUT /crm/configuracoes/assistente/destinos/:acao`: `{ pipelineId, statusKey }`; pipeline
 *   ativo e visível ao operador, etapa aberta e ativa dele. Devolve o mesmo do GET.
 * - `DELETE /crm/configuracoes/assistente/destinos/:acao`: volta a "não configurado".
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDestinoOportunidade(app) {
  const apenasGestao = {
    preHandler: [requireRole(PAPEIS_GESTAO), exigirFeature(CRM_FEATURES.ASSISTENTE)],
  };
  const url = '/crm/configuracoes/assistente/destinos';

  app.get(url, apenasGestao, async (req, reply) => {
    const { tenantId } = req.tenantContext;

    return sendSuccess(reply, await listarDestinosDaOportunidade(tenantId));
  });

  app.put(`${url}/:acao`, apenasGestao, async (req, reply) => {
    const { tenantId, userId } = req.tenantContext;
    const { acao } = acaoDoDestinoParamSchema.parse(req.params);
    const body = salvarDestinoBodySchema.parse(req.body);

    return sendSuccess(reply, await salvarDestinoDaOportunidade(tenantId, acao, body, userId));
  });

  app.delete(`${url}/:acao`, apenasGestao, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const { acao } = acaoDoDestinoParamSchema.parse(req.params);

    return sendSuccess(reply, await removerDestinoDaOportunidade(tenantId, acao));
  });
}
