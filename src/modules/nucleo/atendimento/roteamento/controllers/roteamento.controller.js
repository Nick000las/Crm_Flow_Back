/**
 * @file Controller HTTP de equipes, presença e roteamento do atendimento (S3-C01 a S3-C03). Todas
 * as rotas exigem a flag `atendimento.inbox`. A configuração é do DONO (o MASTER só lê); a
 * presença é de quem atende (DONO e OPERADOR); a lista de filas serve ao filtro do inbox.
 */
import { requireRole } from '#core/auth/rbac.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { ATENDIMENTO_FEATURES } from '#modules/nucleo/atendimento/constants.js';
import {
  PAPEIS_DO_INBOX,
  PAPEIS_QUE_AGEM_NO_INBOX,
} from '#modules/nucleo/atendimento/inbox/constants.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';

import {
  atendenteParamSchema,
  filaParamSchema,
  limiteBodySchema,
  mudancaDaFilaBodySchema,
  novaFilaBodySchema,
  presencaBodySchema,
  roteamentoBodySchema,
} from '../schemas/roteamento.schema.js';
import {
  apagarFilaDoTenant,
  atualizarFilaDoTenant,
  criarFilaDoTenant,
  definirLimiteDoAtendente,
  definirMinhaPresenca,
  definirRoteamento,
  listarFilasDoInbox,
  obterMinhaPresenca,
  obterPainelDoRoteamento,
} from '../services/equipes.service.js';

/**
 * - `GET /atendimento/roteamento` (DONO, MASTER) e `PUT` (DONO): chave e limite padrão.
 * - `POST /atendimento/filas`, `PATCH` e `DELETE /atendimento/filas/:filaId` (DONO).
 * - `PUT /atendimento/atendentes/:usuarioId/limite` (DONO).
 * - `GET /atendimento/filas` (equipe do inbox): para o filtro.
 * - `GET /atendimento/presenca` (equipe do inbox) e `PUT` (DONO, OPERADOR).
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDoRoteamento(app) {
  const flag = exigirFeature(ATENDIMENTO_FEATURES.INBOX);
  const leitura = { preHandler: [requireRole([ROLES.DONO, ROLES.MASTER]), flag] };
  const dono = { preHandler: [requireRole([ROLES.DONO]), flag] };
  const equipe = { preHandler: [requireRole(PAPEIS_DO_INBOX), flag] };
  const quemAtende = { preHandler: [requireRole(PAPEIS_QUE_AGEM_NO_INBOX), flag] };

  app.get('/atendimento/roteamento', leitura, async (req, reply) =>
    sendSuccess(reply, await obterPainelDoRoteamento(leitorDaRequisicao(req))),
  );

  app.put('/atendimento/roteamento', dono, async (req, reply) => {
    const entrada = roteamentoBodySchema.parse(req.body);

    return sendSuccess(reply, await definirRoteamento(leitorDaRequisicao(req), entrada));
  });

  app.get('/atendimento/filas', equipe, async (req, reply) =>
    sendSuccess(reply, await listarFilasDoInbox(leitorDaRequisicao(req))),
  );

  app.post('/atendimento/filas', dono, async (req, reply) => {
    const entrada = novaFilaBodySchema.parse(req.body);

    return sendSuccess(
      reply,
      await criarFilaDoTenant(leitorDaRequisicao(req), entrada),
      HTTP_STATUS.CREATED,
    );
  });

  app.patch('/atendimento/filas/:filaId', dono, async (req, reply) => {
    const { filaId } = filaParamSchema.parse(req.params);
    const entrada = mudancaDaFilaBodySchema.parse(req.body);

    return sendSuccess(
      reply,
      await atualizarFilaDoTenant(leitorDaRequisicao(req), filaId, entrada),
    );
  });

  app.delete('/atendimento/filas/:filaId', dono, async (req, reply) => {
    const { filaId } = filaParamSchema.parse(req.params);

    return sendSuccess(reply, await apagarFilaDoTenant(leitorDaRequisicao(req), filaId));
  });

  app.put('/atendimento/atendentes/:usuarioId/limite', dono, async (req, reply) => {
    const { usuarioId } = atendenteParamSchema.parse(req.params);
    const entrada = limiteBodySchema.parse(req.body);

    return sendSuccess(
      reply,
      await definirLimiteDoAtendente(leitorDaRequisicao(req), usuarioId, entrada),
    );
  });

  app.get('/atendimento/presenca', equipe, async (req, reply) =>
    sendSuccess(reply, await obterMinhaPresenca(leitorDaRequisicao(req))),
  );

  app.put('/atendimento/presenca', quemAtende, async (req, reply) => {
    const entrada = presencaBodySchema.parse(req.body);

    return sendSuccess(reply, await definirMinhaPresenca(leitorDaRequisicao(req), entrada));
  });
}

/** @param {import('fastify').FastifyRequest} req */
function leitorDaRequisicao(req) {
  const { tenantId, userId, role } = req.tenantContext;

  return { tenantId, userId, role };
}
