/**
 * @file Controller HTTP da importação de página por URL (S2-C02, BC-02). HTTP fino; as regras
 * estão em `importacao.service.js`.
 */
import { requireRole } from '#core/auth/rbac.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { ATENDIMENTO_FEATURES } from '#modules/nucleo/atendimento/constants.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';

import { importarUrlSchema } from '../importacao-url/schemas.js';
import { documentoParamSchema } from '../schemas/documentos.schema.js';
import { importarPagina, reimportarPagina } from '../services/importacao.service.js';

const BASE = '/atendimento/conhecimento/documentos';

/**
 * CONTROLLER: só DONO, com a flag `atendimento.ia` (como os documentos).
 *
 * - `POST /atendimento/conhecimento/documentos/importar-url` `{ url }`: 201 se criou um
 *   documento, 200 se a URL já existia e foi reimportada. Resposta `{ documento, criado,
 *   mudou, truncado }`.
 * - `POST /atendimento/conhecimento/documentos/:id/reimportar`: reimporta pela URL guardada
 *   (200).
 *
 * @param {import('fastify').FastifyInstance} app
 * @param {{ buscarPagina?: import('../importacao-url/buscador.js').BuscarPagina }} [dependencias]
 */
export function registrarRotasDeImportacao(app, dependencias = {}) {
  const opcoes = {
    preHandler: [requireRole([ROLES.DONO]), exigirFeature(ATENDIMENTO_FEATURES.IA)],
  };

  app.post(`${BASE}/importar-url`, opcoes, async (req, reply) => {
    const { tenantId, userId } = req.tenantContext;
    const { url } = importarUrlSchema.parse(req.body ?? {});
    const resultado = await importarPagina(
      { tenantId, usuarioId: userId ?? null, url },
      dependencias,
    );

    return sendSuccess(reply, resultado, resultado.criado ? HTTP_STATUS.CREATED : HTTP_STATUS.OK);
  });

  app.post(`${BASE}/:id/reimportar`, opcoes, async (req, reply) => {
    const { tenantId, userId } = req.tenantContext;
    const { id } = documentoParamSchema.parse(req.params);

    return sendSuccess(
      reply,
      await reimportarPagina(
        { tenantId, usuarioId: userId ?? null, documentoId: id },
        dependencias,
      ),
    );
  });
}
