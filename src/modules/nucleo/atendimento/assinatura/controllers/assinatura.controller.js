/**
 * @file Controller HTTP da assinatura do atendente (S2-G08). Todas as rotas exigem a flag
 * `atendimento.inbox`. O padrão do tenant é só do DONO; a preferência é de quem está logado.
 */
import { requireRole } from '#core/auth/rbac.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { ATENDIMENTO_FEATURES } from '#modules/nucleo/atendimento/constants.js';
import {
  PAPEIS_DO_INBOX,
  PAPEIS_QUE_AGEM_NO_INBOX,
} from '#modules/nucleo/atendimento/inbox/constants.js';
import { ROLES } from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';

import {
  padraoDaAssinaturaSchema,
  preferenciaDaAssinaturaSchema,
} from '../schemas/assinatura.schema.js';
import {
  definirPadraoDaAssinatura,
  definirPreferenciaDaAssinatura,
  obterAssinatura,
} from '../services/assinatura.service.js';

/**
 * - `GET /atendimento/assinatura`: a equipe do inbox (MASTER, DONO, OPERADOR).
 * - `PUT /atendimento/assinatura`: só DONO, o padrão do tenant.
 * - `PUT /atendimento/assinatura/minha`: DONO e OPERADOR, a preferência de quem chama.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDaAssinatura(app) {
  const flag = exigirFeature(ATENDIMENTO_FEATURES.INBOX);
  const leitura = { preHandler: [requireRole(PAPEIS_DO_INBOX), flag] };
  const padrao = { preHandler: [requireRole([ROLES.DONO]), flag] };
  const minha = { preHandler: [requireRole(PAPEIS_QUE_AGEM_NO_INBOX), flag] };

  app.get('/atendimento/assinatura', leitura, async (req, reply) =>
    sendSuccess(reply, await obterAssinatura(leitorDaRequisicao(req))),
  );

  app.put('/atendimento/assinatura', padrao, async (req, reply) => {
    const entrada = padraoDaAssinaturaSchema.parse(req.body);

    return sendSuccess(reply, await definirPadraoDaAssinatura(leitorDaRequisicao(req), entrada));
  });

  app.put('/atendimento/assinatura/minha', minha, async (req, reply) => {
    const entrada = preferenciaDaAssinaturaSchema.parse(req.body);

    return sendSuccess(
      reply,
      await definirPreferenciaDaAssinatura(leitorDaRequisicao(req), entrada),
    );
  });
}

/** @param {import('fastify').FastifyRequest} req */
function leitorDaRequisicao(req) {
  const { tenantId, userId, role } = req.tenantContext;

  return { tenantId, userId, role };
}
