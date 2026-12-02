/**
 * @file CONTROLLER: Configurações → permissões por campo (M13).
 */
import { requireRole } from '#core/auth/rbac.js';
import { featureAtiva, garantirFeature } from '#core/tenant/feature-flags.js';
import { sendSuccess } from '#shared/http/response.js';

import { CRM_FEATURES, PAPEIS_GESTAO } from '../constants.js';
import { salvarPermissoesBodySchema } from '../schemas/permissoes.schema.js';
import { obterPermissoes, salvarPermissoes } from '../services/permissoes.service.js';

/**
 * CONTROLLER: Configurações → permissões por campo (M13). HTTP fino. Só
 * DONO/MASTER (papel conferido antes da flag), com `crm.permissoes` (coluna do
 * OPERADOR) ou `crm.assistente` (coluna do BOT, C2) ligada — o OPERADOR já
 * recebe o próprio acesso em `GET /crm/leads/fields`.
 *
 * - `GET /crm/configuracoes/permissoes`: `{ papeis, campos: [{ id, chave,
 *   label, camada, podeRestringir, acessos: { OPERADOR?: 'edit' | 'view' |
 *   'hidden', BOT?: ... } }] }`. Cada papel só aparece com a flag dele
 *   (OPERADOR com `crm.permissoes`, BOT com `crm.assistente`).
 * - `PUT`: `{ OPERADOR?: { [campoId]: acesso }, BOT?: { ... } }` — o mapa
 *   inteiro do papel. Papel com a flag desligada → 403 `FEATURE_NOT_ENABLED`.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasPermissoes(app) {
  const apenasGestao = {
    preHandler: [requireRole(PAPEIS_GESTAO), exigirMatrizDisponivel],
  };

  app.get('/crm/configuracoes/permissoes', apenasGestao, async (req, reply) => {
    const { tenantId } = req.tenantContext;

    return sendSuccess(reply, await obterPermissoes(tenantId));
  });

  app.put('/crm/configuracoes/permissoes', apenasGestao, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const body = salvarPermissoesBodySchema.parse(req.body);

    return sendSuccess(reply, await salvarPermissoes(tenantId, body));
  });
}

/**
 * A matriz existe se algum papel dela existe: `crm.assistente` ligada basta.
 * Sem nenhuma das duas, o 403 de sempre, apontando `crm.permissoes`.
 *
 * @param {import('fastify').FastifyRequest} req
 */
async function exigirMatrizDisponivel(req) {
  const { tenantId } = req.tenantContext;

  if (await featureAtiva(tenantId, CRM_FEATURES.ASSISTENTE)) {
    return;
  }

  await garantirFeature(tenantId, CRM_FEATURES.PERMISSOES);
}
