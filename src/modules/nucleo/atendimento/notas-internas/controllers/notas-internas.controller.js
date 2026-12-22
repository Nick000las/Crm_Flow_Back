/**
 * @file Controller HTTP das notas internas e da menção (S2-G03). Todas as rotas exigem a flag
 * `atendimento.inbox`; o BOT não tem login e não passa aqui.
 */
import { requireRole } from '#core/auth/rbac.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { ATENDIMENTO_FEATURES } from '#modules/nucleo/atendimento/constants.js';
import {
  PAPEIS_DO_INBOX,
  PAPEIS_QUE_AGEM_NO_INBOX,
} from '#modules/nucleo/atendimento/inbox/constants.js';
import { conversaParamSchema } from '#modules/nucleo/atendimento/inbox/schemas/vinculo.schema.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';

import {
  criarNotaBodySchema,
  editarNotaBodySchema,
  notaParamSchema,
} from '../schemas/notas-internas.schema.js';
import {
  colegasParaMencao,
  criarNotaNaConversa,
  editarNotaDaConversa,
  listarNotasDaConversa,
  listarVersoesDaNota,
} from '../services/notas-internas.service.js';

/**
 * CONTROLLER:
 *
 * - `GET /atendimento/conversas/:conversaId/notas` e `.../colegas-para-mencao`: a equipe que vê a
 *   conversa (MASTER, DONO, OPERADOR);
 * - `POST /atendimento/conversas/:conversaId/notas` `{ texto, mencoes? }`: DONO e OPERADOR (o
 *   MASTER só lê, como no resto do inbox);
 * - `PATCH .../notas/:notaId` `{ texto, mencoes, editadaEm }`: só o autor (409 se a nota mudou);
 * - `GET .../notas/:notaId/versoes`: a equipe que vê a conversa. Nota não se exclui.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDasNotasInternas(app) {
  const flag = exigirFeature(ATENDIMENTO_FEATURES.INBOX);
  const leitura = { preHandler: [requireRole(PAPEIS_DO_INBOX), flag] };
  const escrita = { preHandler: [requireRole(PAPEIS_QUE_AGEM_NO_INBOX), flag] };

  app.get('/atendimento/conversas/:conversaId/notas', leitura, async (req, reply) => {
    const { conversaId } = conversaParamSchema.parse(req.params);

    return sendSuccess(reply, await listarNotasDaConversa(leitorDaRequisicao(req), conversaId));
  });

  app.get('/atendimento/conversas/:conversaId/colegas-para-mencao', leitura, async (req, reply) => {
    const { conversaId } = conversaParamSchema.parse(req.params);

    return sendSuccess(reply, await colegasParaMencao(leitorDaRequisicao(req), conversaId));
  });

  app.post('/atendimento/conversas/:conversaId/notas', escrita, async (req, reply) => {
    const { conversaId } = conversaParamSchema.parse(req.params);
    const entrada = criarNotaBodySchema.parse(req.body);

    return sendSuccess(
      reply,
      await criarNotaNaConversa(leitorDaRequisicao(req), conversaId, entrada),
      HTTP_STATUS.CREATED,
    );
  });

  app.patch('/atendimento/conversas/:conversaId/notas/:notaId', escrita, async (req, reply) => {
    const ids = notaParamSchema.parse(req.params);
    const entrada = editarNotaBodySchema.parse(req.body);

    return sendSuccess(
      reply,
      await editarNotaDaConversa(leitorDaRequisicao(req), { ...ids, ...entrada }),
    );
  });

  app.get(
    '/atendimento/conversas/:conversaId/notas/:notaId/versoes',
    leitura,
    async (req, reply) => {
      const { conversaId, notaId } = notaParamSchema.parse(req.params);

      return sendSuccess(
        reply,
        await listarVersoesDaNota(leitorDaRequisicao(req), conversaId, notaId),
      );
    },
  );
}

/** @param {import('fastify').FastifyRequest} req */
function leitorDaRequisicao(req) {
  const { tenantId, userId, role } = req.tenantContext;

  return { tenantId, userId, role };
}
