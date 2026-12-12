/**
 * @file Aceite dos documentos legais pelo usuário (M2 da sprint de negócio). Do core: vale para
 * todo tenant. Estas rotas respondem mesmo com aceite pendente — são a saída do bloqueio.
 */
import { z } from 'zod';

import { authenticateHook } from '#core/auth/rbac.js';
import { ROTA_BLOQUEADA_NA_IMPERSONACAO } from '#core/impersonacao/constants.js';
import { aceitarDocumentoLegal } from '#core/legal/aceites-legais.js';
import { buscarDocumentoLegal, listarDocumentosAgendados } from '#core/legal/documentos-legais.js';
import { pendenciasLegais, ROTA_SEM_ACEITE_LEGAL } from '#core/legal/portao-legal.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';
import { uuidSchema } from '#shared/validators/index.js';

const USER_AGENT_MAX = 512;

const idParamSchema = z.object({ id: uuidSchema });

const aceiteBodySchema = z.object({ documentoId: uuidSchema }).strict();

/**
 * Decisões do dono (11/12): o texto vem do banco; o aceite guarda IP e
 * user-agent; as versões com vigência futura aparecem em `agendados` para
 * o front avisar antes da data.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registerLegalRoutes(app) {
  const livre = { preHandler: authenticateHook, config: ROTA_SEM_ACEITE_LEGAL };

  app.get('/legal/pendencias', livre, async (req, reply) => {
    const [pendencias, agendados] = await Promise.all([
      pendenciasLegais(req.tenantContext),
      listarDocumentosAgendados(),
    ]);

    return sendSuccess(reply, { ...pendencias, agendados });
  });

  app.get('/legal/documentos/:id', livre, async (req, reply) => {
    const { id } = idParamSchema.parse(req.params);

    return sendSuccess(reply, await buscarDocumentoLegal(id));
  });

  // O suporte nunca aceita pelo cliente (M4).
  const aceite = { ...livre, config: { ...ROTA_SEM_ACEITE_LEGAL, ...ROTA_BLOQUEADA_NA_IMPERSONACAO } };

  app.post('/legal/aceites', aceite, async (req, reply) => {
    const { documentoId } = aceiteBodySchema.parse(req.body);
    const { aceite, criado } = await aceitarDocumentoLegal({
      ...req.tenantContext,
      documentoId,
      ip: req.ip,
      userAgent: req.headers['user-agent']?.slice(0, USER_AGENT_MAX) ?? null,
    });

    return sendSuccess(reply, aceite, criado ? HTTP_STATUS.CREATED : HTTP_STATUS.OK);
  });
}
