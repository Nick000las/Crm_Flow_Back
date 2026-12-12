/**
 * @file Controller HTTP das etiquetas de conversa (S2-A07, INB-20): o catálogo e o vínculo com a
 * conversa. Todas as rotas exigem a flag `atendimento.inbox`; o BOT não tem login e não passa aqui
 * (ele etiqueta pela ferramenta `etiquetar`, C13).
 */
import { requireRole } from '#core/auth/rbac.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { ATENDIMENTO_FEATURES } from '#modules/nucleo/atendimento/constants.js';
import {
  PAPEIS_DO_INBOX,
  PAPEIS_QUE_AGEM_NO_INBOX,
} from '#modules/nucleo/atendimento/inbox/constants.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';

import { PAPEIS_QUE_GERENCIAM_ETIQUETAS } from '../constants.js';
import {
  conversaEtiquetaParamSchema,
  criarEtiquetaBodySchema,
  editarEtiquetaBodySchema,
  etiquetaParamSchema,
  listarEtiquetasQuerySchema,
} from '../schemas/etiquetas.schema.js';
import {
  criarEtiquetaDoCatalogo,
  editarEtiquetaDoCatalogo,
  etiquetarConversa,
  listarCatalogoDeEtiquetas,
  tirarEtiquetaDaConversa,
} from '../services/etiquetas.service.js';

/**
 * CONTROLLER:
 *
 * - `GET /atendimento/etiquetas?incluirDesativadas=`: a equipe (MASTER, DONO, OPERADOR) lê o
 *   catálogo com quantas conversas abertas cada etiqueta tem para ela;
 * - `POST /atendimento/etiquetas` `{ nome, cor? }` e `PATCH /atendimento/etiquetas/:etiquetaId`
 *   `{ nome?, cor?, ativa? }`: só o DONO gerencia o catálogo;
 * - `PUT` e `DELETE /atendimento/conversas/:conversaId/etiquetas/:etiquetaId`: DONO e OPERADOR
 *   etiquetam e tiram (o MASTER só lê, como no resto do inbox).
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDasEtiquetas(app) {
  const flag = exigirFeature(ATENDIMENTO_FEATURES.INBOX);
  const leitura = { preHandler: [requireRole(PAPEIS_DO_INBOX), flag] };
  const gestao = { preHandler: [requireRole(PAPEIS_QUE_GERENCIAM_ETIQUETAS), flag] };
  const escrita = { preHandler: [requireRole(PAPEIS_QUE_AGEM_NO_INBOX), flag] };

  app.get('/atendimento/etiquetas', leitura, async (req, reply) => {
    const filtro = listarEtiquetasQuerySchema.parse(req.query);

    return sendSuccess(reply, await listarCatalogoDeEtiquetas(leitorDaRequisicao(req), filtro));
  });

  app.post('/atendimento/etiquetas', gestao, async (req, reply) => {
    const dados = criarEtiquetaBodySchema.parse(req.body);

    return sendSuccess(
      reply,
      await criarEtiquetaDoCatalogo(leitorDaRequisicao(req), dados),
      HTTP_STATUS.CREATED,
    );
  });

  app.patch('/atendimento/etiquetas/:etiquetaId', gestao, async (req, reply) => {
    const { etiquetaId } = etiquetaParamSchema.parse(req.params);
    const mudanca = editarEtiquetaBodySchema.parse(req.body);

    return sendSuccess(
      reply,
      await editarEtiquetaDoCatalogo(leitorDaRequisicao(req), etiquetaId, mudanca),
    );
  });

  app.put(
    '/atendimento/conversas/:conversaId/etiquetas/:etiquetaId',
    escrita,
    async (req, reply) => {
      const { conversaId, etiquetaId } = conversaEtiquetaParamSchema.parse(req.params);

      return sendSuccess(
        reply,
        await etiquetarConversa(leitorDaRequisicao(req), conversaId, etiquetaId),
      );
    },
  );

  app.delete(
    '/atendimento/conversas/:conversaId/etiquetas/:etiquetaId',
    escrita,
    async (req, reply) => {
      const { conversaId, etiquetaId } = conversaEtiquetaParamSchema.parse(req.params);

      return sendSuccess(
        reply,
        await tirarEtiquetaDaConversa(leitorDaRequisicao(req), conversaId, etiquetaId),
      );
    },
  );
}

/** @param {import('fastify').FastifyRequest} req */
function leitorDaRequisicao(req) {
  const { tenantId, userId, role } = req.tenantContext;

  return { tenantId, userId, role };
}
