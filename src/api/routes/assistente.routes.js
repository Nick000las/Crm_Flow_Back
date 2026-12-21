/**
 * @file Assistente de configuração (M8.2 da sprint de negócio): um turno da conversa e o que ele
 * configura, para o DONO; as demandas que ele ainda não atende, para o MASTER.
 */
import { z } from 'zod';

import { listarAlvos,propor } from '#core/assistente/assistente.service.js';
import { AUTOR, LIMITES_DO_ASSISTENTE } from '#core/assistente/constants.js';
import { listarDemandas } from '#core/assistente/demandas.repository.js';
import { authenticateHook, requireRole } from '#core/auth/rbac.js';
import { ROTA_BLOQUEADA_NA_IMPERSONACAO } from '#core/impersonacao/constants.js';
import { ROLES } from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';
import { paginacaoSchema } from '#shared/validators/index.js';

const proporBodySchema = z
  .object({
    alvo: z.string().min(1).max(LIMITES_DO_ASSISTENTE.ALVO),
    mensagens: z
      .array(
        z
          .object({
            autor: z.enum([AUTOR.CLIENTE, AUTOR.ASSISTENTE]),
            // O Postgres não grava o caractere nulo, e a demanda guarda o texto.
            texto: z
              .string()
              .transform((texto) => texto.replaceAll('\0', ''))
              .pipe(z.string().trim().min(1).max(LIMITES_DO_ASSISTENTE.TEXTO)),
          })
          .strict(),
      )
      .min(1)
      .max(LIMITES_DO_ASSISTENTE.MENSAGENS)
      .refine((mensagens) => mensagens.at(-1)?.autor === AUTOR.CLIENTE, {
        message: 'A última mensagem precisa ser do cliente',
      }),
  })
  .strict();

/** @param {import('fastify').FastifyInstance} app */
export function registerAssistenteRoutes(app) {
  const soDono = { preHandler: [authenticateHook, requireRole([ROLES.DONO])] };

  app.get('/assistente/alvos', soDono, async (req, reply) =>
    sendSuccess(reply, await listarAlvos(req.tenantContext.tenantId)),
  );

  // Gasta o teto de IA do cliente: o suporte (impersonação) não usa.
  app.post(
    '/assistente/propostas',
    { ...soDono, config: ROTA_BLOQUEADA_NA_IMPERSONACAO },
    async (req, reply) => {
      const { tenantId, userId } = req.tenantContext;

      return sendSuccess(
        reply,
        await propor({ tenantId, userId }, proporBodySchema.parse(req.body)),
      );
    },
  );

  app.get(
    '/admin/assistente/demandas',
    { preHandler: [authenticateHook, requireRole([ROLES.MASTER])] },
    async (req, reply) =>
      sendSuccess(reply, await listarDemandas(paginacaoSchema.parse(req.query))),
  );
}
