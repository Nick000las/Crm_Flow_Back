/**
 * @file Documentos legais no painel (M2 da sprint de negócio): o MASTER publica versões e lê os
 * aceites de cada tenant.
 */
import { z } from 'zod';

import { authenticateHook, requireRole } from '#core/auth/rbac.js';
import { listarAceitesDoTenant } from '#core/legal/aceites-legais.js';
import {
  buscarDocumentoLegal,
  listarDocumentosLegais,
  publicarDocumentoLegal,
} from '#core/legal/documentos-legais.js';
import { DOCUMENTO_LEGAL, HTTP_STATUS, ROLES } from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';
import { uuidSchema } from '#shared/validators/index.js';

// Folga larga para termos longos em Markdown; o limite só barra o absurdo.
const CONTEUDO_MAX = 200_000;

const idParamSchema = z.object({ id: uuidSchema });

// Decisão do dono (11/12): a publicação escolhe a vigência, agora (sem o
// campo) ou numa data futura, com fuso explícito.
const publicarBodySchema = z
  .object({
    tipo: z.enum(Object.values(DOCUMENTO_LEGAL)),
    conteudo: z
      .string()
      .trim()
      .min(1, 'O texto do documento é obrigatório')
      .max(CONTEUDO_MAX, `O texto pode ter até ${CONTEUDO_MAX} caracteres`),
    vigenteDesde: z
      .string()
      .datetime({ offset: true })
      .transform((valor) => new Date(valor))
      .refine((data) => data > new Date(), 'A vigência não pode estar no passado')
      .optional(),
  })
  .strict();

/** @param {import('fastify').FastifyInstance} app */
export function registerAdminDocumentosLegaisRoutes(app) {
  const protegida = { preHandler: [authenticateHook, requireRole([ROLES.MASTER])] };

  app.post('/admin/documentos-legais', protegida, async (req, reply) => {
    const body = publicarBodySchema.parse(req.body);
    const publicado = await publicarDocumentoLegal({
      ...body,
      autorId: req.tenantContext.userId,
    });

    return sendSuccess(reply, publicado, HTTP_STATUS.CREATED);
  });

  app.get('/admin/documentos-legais', protegida, async (_req, reply) =>
    sendSuccess(reply, await listarDocumentosLegais()),
  );

  app.get('/admin/documentos-legais/:id', protegida, async (req, reply) => {
    const { id } = idParamSchema.parse(req.params);

    return sendSuccess(reply, await buscarDocumentoLegal(id));
  });

  // O tenant pode já ter sido excluído: o aceite fica (prova), então não se
  // confere se ele existe.
  app.get('/admin/tenants/:id/aceites-legais', protegida, async (req, reply) => {
    const { id } = idParamSchema.parse(req.params);

    return sendSuccess(reply, await listarAceitesDoTenant(id));
  });
}
