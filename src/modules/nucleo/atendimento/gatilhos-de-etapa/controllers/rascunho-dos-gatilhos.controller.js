/**
 * @file Controller HTTP do rascunho e da publicação dos gatilhos de etapa (S3-E04). Só o DONO, com
 * a flag `atendimento.ia`.
 */
import { requireRole } from '#core/auth/rbac.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { ATENDIMENTO_FEATURES } from '#modules/nucleo/atendimento/constants.js';
import { sendSuccess } from '#shared/http/response.js';

import { PAPEIS_DOS_GATILHOS } from '../constants.js';
import {
  publicarGatilhosSchema,
  salvarRascunhoDosGatilhosSchema,
} from '../schemas/rascunho-dos-gatilhos.schema.js';
import {
  descartarRascunhoDosGatilhos,
  obterRascunhoDosGatilhos,
  publicarRascunhoDosGatilhos,
  salvarRascunhoDosGatilhos,
} from '../services/rascunho-dos-gatilhos.service.js';

const BASE = '/atendimento/configuracao/gatilhos-de-etapa';

/**
 * CONTROLLER: `GET|PUT|DELETE .../gatilhos-de-etapa/rascunho` e `POST .../publicar`.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDoRascunhoDosGatilhos(app) {
  const doDono = {
    preHandler: [
      requireRole([...PAPEIS_DOS_GATILHOS.GRAVAR]),
      exigirFeature(ATENDIMENTO_FEATURES.IA),
    ],
  };

  app.get(`${BASE}/rascunho`, doDono, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');

    return sendSuccess(reply, await obterRascunhoDosGatilhos(req.tenantContext.tenantId));
  });

  app.put(`${BASE}/rascunho`, doDono, async (req, reply) => {
    const { tenantId, userId } = req.tenantContext;
    const corpo = salvarRascunhoDosGatilhosSchema.parse(req.body);

    return sendSuccess(
      reply,
      await salvarRascunhoDosGatilhos(tenantId, { ...corpo, usuarioId: userId }),
    );
  });

  app.delete(`${BASE}/rascunho`, doDono, async (req, reply) =>
    sendSuccess(reply, await descartarRascunhoDosGatilhos(req.tenantContext.tenantId)),
  );

  app.post(`${BASE}/publicar`, doDono, async (req, reply) => {
    const corpo = publicarGatilhosSchema.parse(req.body);
    const { tenantId, userId, role } = req.tenantContext;
    const publicado = await publicarRascunhoDosGatilhos(
      { tenantId, usuarioId: userId, papel: role, origem: 'usuario' },
      corpo,
    );

    req.log.info({ versao: publicado.gatilhos.versao }, 'Gatilhos de etapa publicados');

    return sendSuccess(reply, publicado);
  });
}
