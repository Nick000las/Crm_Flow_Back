/**
 * @file Controller HTTP do expurgo das conversas antigas (S3-F03). Sem flag: a regra de privacidade
 * vale para todo tenant com o módulo, e o DONO precisa conseguir desligá-la.
 */
import { requireRole } from '#core/auth/rbac.js';
import { ROLES } from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';

import { expurgoBodySchema, simulacaoBodySchema } from '../schemas/expurgo.schema.js';
import {
  definirExpurgo,
  listarExecucoesDoExpurgo,
  obterExpurgo,
  simular,
} from '../services/expurgo.service.js';

/**
 * - `GET /atendimento/expurgo` e `GET /atendimento/expurgo/execucoes`: DONO e MASTER.
 * - `PUT /atendimento/expurgo` `{ ligado, mesesConversa, mesesMidia }`: DONO. 409 ao ligar ou encurtar
 *   sem simulação dos mesmos prazos.
 * - `POST /atendimento/expurgo/simular` `{ mesesConversa, mesesMidia }`: DONO.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDoExpurgo(app) {
  const leitura = { preHandler: [requireRole([ROLES.DONO, ROLES.MASTER])] };
  const dono = { preHandler: [requireRole([ROLES.DONO])] };

  app.get('/atendimento/expurgo', leitura, async (req, reply) =>
    sendSuccess(reply, await obterExpurgo(req.tenantContext.tenantId)),
  );

  app.get('/atendimento/expurgo/execucoes', leitura, async (req, reply) =>
    sendSuccess(reply, await listarExecucoesDoExpurgo(req.tenantContext.tenantId)),
  );

  app.put('/atendimento/expurgo', dono, async (req, reply) => {
    const { tenantId, userId } = req.tenantContext;
    const entrada = expurgoBodySchema.parse(req.body);

    return sendSuccess(reply, await definirExpurgo(tenantId, { ...entrada, usuarioId: userId }));
  });

  app.post('/atendimento/expurgo/simular', dono, async (req, reply) =>
    sendSuccess(
      reply,
      await simular(req.tenantContext.tenantId, simulacaoBodySchema.parse(req.body)),
    ),
  );
}
