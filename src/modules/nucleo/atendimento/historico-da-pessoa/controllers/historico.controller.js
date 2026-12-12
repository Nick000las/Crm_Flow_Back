/**
 * @file Controller HTTP da linha do tempo da pessoa (E04). HTTP fino: a visibilidade, a intercalação
 * e o cursor estão no service.
 */
import { requireRole } from '#core/auth/rbac.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { ATENDIMENTO_FEATURES } from '#modules/nucleo/atendimento/constants.js';
import { ROLES } from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';

import {
  historicoDaPessoaQuerySchema,
  pessoaDoHistoricoParamSchema,
} from '../schemas/historico.schema.js';
import { consultarHistoricoDaPessoa } from '../services/historico-da-pessoa.service.js';

/**
 * CONTROLLER: DONO e OPERADOR, flag `atendimento.inbox`.
 *
 * - `GET /atendimento/pessoas/:pessoaId/historico?tipo=&limite=&cursor=`
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDoHistoricoDaPessoa(app) {
  const opcoes = {
    preHandler: [
      requireRole([ROLES.DONO, ROLES.OPERADOR]),
      exigirFeature(ATENDIMENTO_FEATURES.INBOX),
    ],
  };

  app.get('/atendimento/pessoas/:pessoaId/historico', opcoes, async (req, reply) => {
    const { tenantId, userId, role } = req.tenantContext;
    const { pessoaId } = pessoaDoHistoricoParamSchema.parse(req.params);
    const consulta = historicoDaPessoaQuerySchema.parse(req.query ?? {});

    return sendSuccess(
      reply,
      await consultarHistoricoDaPessoa({ tenantId, userId, role }, pessoaId, consulta),
    );
  });
}
