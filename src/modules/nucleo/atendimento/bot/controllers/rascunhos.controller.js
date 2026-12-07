/**
 * @file Controller HTTP do rascunho do modo sombra (S1-D01): ler o pendente da conversa e as
 * ações aprovar, editar e assumir, no inbox.
 */
import { requireRole } from '#core/auth/rbac.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { ATENDIMENTO_FEATURES } from '#modules/nucleo/atendimento/constants.js';
import { PAPEIS_DO_INBOX } from '#modules/nucleo/atendimento/inbox/constants.js';
import { sendSuccess } from '#shared/http/response.js';

import {
  conversaDoRascunhoParamSchema,
  editarRascunhoBodySchema,
  rascunhoParamSchema,
  semCorpoSchema,
} from '../schemas/rascunhos.schema.js';
import {
  aprovarRascunho,
  assumirRascunhoDaConversa,
  editarRascunho,
  obterRascunhoPendente,
} from '../services/rascunhos.service.js';

/**
 * CONTROLLER: a equipe do inbox (MASTER, DONO, OPERADOR) com a flag `atendimento.inbox`. A
 * visibilidade (EQP-06) e o "MASTER só lê" são do service.
 *
 * - `GET /atendimento/conversas/:conversaId/rascunho`
 * - `POST /atendimento/conversas/:conversaId/rascunhos/:rascunhoId/aprovar`
 * - `POST /atendimento/conversas/:conversaId/rascunhos/:rascunhoId/editar` com `{ texto }`
 * - `POST /atendimento/conversas/:conversaId/rascunhos/:rascunhoId/assumir`
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDoRascunho(app) {
  const opcoes = {
    preHandler: [requireRole([...PAPEIS_DO_INBOX]), exigirFeature(ATENDIMENTO_FEATURES.INBOX)],
  };
  const base = '/atendimento/conversas/:conversaId/rascunhos/:rascunhoId';

  app.get('/atendimento/conversas/:conversaId/rascunho', opcoes, async (req, reply) => {
    const { conversaId } = conversaDoRascunhoParamSchema.parse(req.params);

    return sendSuccess(reply, await obterRascunhoPendente(leitorDaRequisicao(req), conversaId));
  });

  app.post(`${base}/aprovar`, opcoes, async (req, reply) => {
    const { conversaId, rascunhoId } = rascunhoParamSchema.parse(req.params);

    semCorpoSchema.parse(req.body ?? {});

    return sendSuccess(
      reply,
      await aprovarRascunho(leitorDaRequisicao(req), conversaId, rascunhoId),
    );
  });

  app.post(`${base}/editar`, opcoes, async (req, reply) => {
    const { conversaId, rascunhoId } = rascunhoParamSchema.parse(req.params);
    const entrada = editarRascunhoBodySchema.parse(req.body);

    return sendSuccess(
      reply,
      await editarRascunho(leitorDaRequisicao(req), conversaId, rascunhoId, entrada),
    );
  });

  app.post(`${base}/assumir`, opcoes, async (req, reply) => {
    const { conversaId, rascunhoId } = rascunhoParamSchema.parse(req.params);

    semCorpoSchema.parse(req.body ?? {});

    return sendSuccess(
      reply,
      await assumirRascunhoDaConversa(leitorDaRequisicao(req), conversaId, rascunhoId),
    );
  });
}

/** @param {import('fastify').FastifyRequest} req */
function leitorDaRequisicao(req) {
  const { tenantId, userId, role } = req.tenantContext;

  return { tenantId, userId, role };
}
