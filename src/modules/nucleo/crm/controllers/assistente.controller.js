/**
 * @file Controller HTTP para configuração de ações permitidas ao Assistente (BOT) no CRM.
 */
import { requireRole } from '#core/auth/rbac.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { sendSuccess } from '#shared/http/response.js';

import { CRM_FEATURES, PAPEIS_GESTAO } from '../constants.js';
import { salvarAcoesAssistenteBodySchema } from '../schemas/assistente.schema.js';
import { obterAcoesDoAssistente, salvarAcoesDoAssistente } from '../services/acoes.service.js';

/**
 * CONTROLLER: Configurações → Assistente (C2). HTTP fino. Só DONO/MASTER
 * (papel conferido antes da flag) e só com `crm.assistente`.
 *
 * - `GET /crm/configuracoes/assistente/acoes`: `{ liberaveis: [{ acao, label,
 *   permitido }], proibidas: [{ acao, label }] }`.
 * - `PUT`: `{ acoes: { [acao]: boolean } }`, só liberáveis; devolve o mesmo do GET.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasAssistente(app) {
  const apenasGestao = {
    preHandler: [requireRole(PAPEIS_GESTAO), exigirFeature(CRM_FEATURES.ASSISTENTE)],
  };
  const url = '/crm/configuracoes/assistente/acoes';

  app.get(url, apenasGestao, async (req, reply) => {
    const { tenantId } = req.tenantContext;

    return sendSuccess(reply, await obterAcoesDoAssistente(tenantId));
  });

  app.put(url, apenasGestao, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const { acoes } = salvarAcoesAssistenteBodySchema.parse(req.body);

    return sendSuccess(reply, await salvarAcoesDoAssistente(tenantId, acoes));
  });
}
