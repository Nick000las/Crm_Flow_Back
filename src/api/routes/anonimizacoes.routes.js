/**
 * @file Rotas HTTP para consulta de pendências de anonimização de titulares.
 */
import { listarPendencias } from '#core/anonimizacao/anonimizacao.js';
import { PAPEIS_DAS_PENDENCIAS } from '#core/anonimizacao/constants.js';
import { authenticateHook, requireRole } from '#core/auth/rbac.js';
import { AppError } from '#core/errors/app-error.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';
import { sendSuccess } from '#shared/http/response.js';

/**
 * Pendências de anonimização do tenant (C4, `#core/anonimizacao`). Do core,
 * não de um módulo: a pendência é de qualquer módulo com o gancho
 * `anonimizarTitular`. Só leitura, só DONO e MASTER do tenant do token; o
 * MASTER sem empresa no token (`tenantId` nulo) recebe 403.
 *
 * `GET /anonimizacoes/pendentes` → as não concluídas:
 * `[{ id, pessoaId, modulo, tentativas, ultimoErro, proximaTentativaEm, criadaEm }]`
 * (`ultimoErro` é só o código).
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registerAnonimizacoesRoutes(app) {
  const opcoes = { preHandler: [authenticateHook, requireRole([...PAPEIS_DAS_PENDENCIAS])] };

  app.get('/anonimizacoes/pendentes', opcoes, async (req, reply) => {
    const { tenantId } = req.tenantContext;

    if (!tenantId) {
      throw new AppError({
        statusCode: HTTP_STATUS.FORBIDDEN,
        code: ERROR_CODES.FORBIDDEN,
        message: 'Escolha uma empresa para ver as pendências de anonimização.',
      });
    }

    return sendSuccess(reply, await listarPendencias(tenantId));
  });
}
