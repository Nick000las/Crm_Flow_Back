/**
 * @file Controller HTTP para cadastro e gestão de canais de atendimento.
 */
import { requireRole } from '#core/auth/rbac.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';

import { ATENDIMENTO_FEATURES, PAPEIS_DO_CADASTRO_DE_CANAIS } from '../constants.js';
import {
  atualizarCanalBodySchema,
  canalIdParamSchema,
  criarCanalBodySchema,
  filaDoCanalBodySchema,
} from '../schemas/canais.schema.js';
import {
  cadastrarCanal,
  editarCanal,
  listarCanaisDoTenant,
  vincularFilaDoCanal,
} from '../services/canais.service.js';

/**
 * CONTROLLER: cadastro de canais do WhatsApp. HTTP fino. Só DONO/MASTER
 * (papel conferido antes da flag) e só com `atendimento.canal_whatsapp`.
 *
 * - `GET /atendimento/canais`: lista do tenant.
 * - `POST /atendimento/canais`: cria (201).
 * - `PUT /atendimento/canais/:id`: atualiza, parcial; `token: null` apaga o token.
 *
 * - `PUT /atendimento/canais/:id/fila` (só DONO, também com `atendimento.inbox`): a fila das
 *   conversas novas do número (`{ filaId: uuid | null }`).
 *
 * A resposta nunca traz o token (`tokenConfigurado` diz se existe).
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDeCanais(app) {
  const opcoes = {
    preHandler: [
      requireRole(PAPEIS_DO_CADASTRO_DE_CANAIS),
      exigirFeature(ATENDIMENTO_FEATURES.CANAL_WHATSAPP),
    ],
  };
  const url = '/atendimento/canais';

  app.get(url, opcoes, async (req, reply) => {
    const { tenantId } = req.tenantContext;

    return sendSuccess(reply, await listarCanaisDoTenant(tenantId));
  });

  app.post(url, opcoes, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const corpo = criarCanalBodySchema.parse(req.body);

    return sendSuccess(reply, await cadastrarCanal(tenantId, corpo), HTTP_STATUS.CREATED);
  });

  app.put(`${url}/:id`, opcoes, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const { id } = canalIdParamSchema.parse(req.params);
    const corpo = atualizarCanalBodySchema.parse(req.body);

    return sendSuccess(reply, await editarCanal(tenantId, id, corpo));
  });

  const soDono = {
    preHandler: [
      requireRole([ROLES.DONO]),
      exigirFeature(ATENDIMENTO_FEATURES.CANAL_WHATSAPP),
      exigirFeature(ATENDIMENTO_FEATURES.INBOX),
    ],
  };

  app.put(`${url}/:id/fila`, soDono, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const { id } = canalIdParamSchema.parse(req.params);
    const corpo = filaDoCanalBodySchema.parse(req.body);

    return sendSuccess(reply, await vincularFilaDoCanal(tenantId, id, corpo));
  });
}
