/**
 * @file Controller HTTP do canvas da rotina, do rascunho e da publicação (S3-E01, S3-E02, S3-E04).
 * Só o DONO, com a flag `atendimento.ia`.
 */
import { requireRole } from '#core/auth/rbac.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { ATENDIMENTO_FEATURES } from '#modules/nucleo/atendimento/constants.js';
import { sendSuccess } from '#shared/http/response.js';

import { PAPEIS_DAS_ROTINAS } from '../constants.js';
import {
  converterSchema,
  previaDoFluxoSchema,
  publicarSchema,
  salvarRascunhoSchema,
} from '../schemas/fluxo.schema.js';
import { rotinaParamSchema } from '../schemas/rotinas.schema.js';
import {
  converterRotina,
  descartarRascunho,
  obterCatalogoParaOCanvas,
  obterRascunho,
  previaDoFluxo,
  publicarRascunho,
  salvarRascunho,
} from '../services/rascunhos.service.js';

/**
 * CONTROLLER, sob `/atendimento/configuracao/rotinas`:
 *
 * - `GET /catalogo-do-fluxo`, `POST /fluxo/previa`
 * - `POST /:id/converter`, `GET|PUT|DELETE /:id/rascunho`, `POST /:id/publicar`
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDoFluxo(app) {
  const doDono = {
    preHandler: [requireRole([...PAPEIS_DAS_ROTINAS]), exigirFeature(ATENDIMENTO_FEATURES.IA)],
  };
  const base = '/atendimento/configuracao/rotinas';

  app.get(`${base}/catalogo-do-fluxo`, doDono, async (req, reply) =>
    sendSuccess(reply, await obterCatalogoParaOCanvas(req.tenantContext.tenantId)),
  );

  app.post(`${base}/fluxo/previa`, doDono, async (req, reply) => {
    const { grafo } = previaDoFluxoSchema.parse(req.body);

    return sendSuccess(reply, await previaDoFluxo(req.tenantContext.tenantId, grafo));
  });

  app.post(`${base}/:id/converter`, doDono, async (req, reply) => {
    const { tenantId, userId } = req.tenantContext;
    const { id } = rotinaParamSchema.parse(req.params);
    const { modo } = converterSchema.parse(req.body);

    return sendSuccess(reply, await converterRotina({ tenantId, usuarioId: userId }, id, modo));
  });

  app.get(`${base}/:id/rascunho`, doDono, async (req, reply) => {
    const { id } = rotinaParamSchema.parse(req.params);

    reply.header('Cache-Control', 'no-store');

    return sendSuccess(reply, await obterRascunho(req.tenantContext.tenantId, id));
  });

  app.put(`${base}/:id/rascunho`, doDono, async (req, reply) => {
    const { tenantId, userId } = req.tenantContext;
    const { id } = rotinaParamSchema.parse(req.params);
    const corpo = salvarRascunhoSchema.parse(req.body);

    return sendSuccess(reply, await salvarRascunho(tenantId, id, { ...corpo, usuarioId: userId }));
  });

  app.delete(`${base}/:id/rascunho`, doDono, async (req, reply) => {
    const { id } = rotinaParamSchema.parse(req.params);

    return sendSuccess(reply, await descartarRascunho(req.tenantContext.tenantId, id));
  });

  app.post(`${base}/:id/publicar`, doDono, async (req, reply) => {
    const { tenantId, userId } = req.tenantContext;
    const { id } = rotinaParamSchema.parse(req.params);
    const corpo = publicarSchema.parse(req.body);
    const publicado = await publicarRascunho(tenantId, id, { ...corpo, usuarioId: userId });

    req.log.info({ rotinaId: id, versao: publicado.rotina.versao }, 'Rotina publicada');

    return sendSuccess(reply, publicado);
  });
}
