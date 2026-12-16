/**
 * @file Controller HTTP da exportação das conversas de um titular (S2-G11). HTTP fino.
 */
import { requireRole } from '#core/auth/rbac.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { ATENDIMENTO_FEATURES } from '#modules/nucleo/atendimento/constants.js';
import { ROLES } from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';

/** Pedido aceito: a geração roda depois (202). */
import {
  pedidoDaExportacaoParamSchema,
  pessoaDaExportacaoParamSchema,
} from '../schemas/exportacao-do-titular.schema.js';
import {
  baixarExportacao,
  consultarExportacao,
  listarExportacoes,
  solicitarExportacao,
} from '../services/exportacao-do-titular.service.js';

const HTTP_ACEITO = 202;

/**
 * CONTROLLER: só DONO (LGPD: a exportação sai da empresa), flag `atendimento.inbox`.
 *
 * - `POST /atendimento/pessoas/:pessoaId/exportacoes` → 202 com `{ id, status: 'pendente' }`
 * - `GET /atendimento/pessoas/:pessoaId/exportacoes` → os últimos pedidos
 * - `GET /atendimento/pessoas/:pessoaId/exportacoes/:exportacaoId` → estado de um pedido
 * - `GET /atendimento/pessoas/:pessoaId/exportacoes/:exportacaoId/download` → URL assinada (só `pronta`)
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDaExportacaoDoTitular(app) {
  const opcoes = {
    preHandler: [requireRole([ROLES.DONO]), exigirFeature(ATENDIMENTO_FEATURES.INBOX)],
  };
  const base = '/atendimento/pessoas/:pessoaId/exportacoes';

  app.post(base, opcoes, async (req, reply) => {
    const { tenantId, userId, role } = req.tenantContext;
    const { pessoaId } = pessoaDaExportacaoParamSchema.parse(req.params);

    return sendSuccess(
      reply,
      await solicitarExportacao({ tenantId, usuarioId: userId, papel: role }, pessoaId),
      HTTP_ACEITO,
    );
  });

  app.get(base, opcoes, async (req, reply) => {
    const { tenantId, userId, role } = req.tenantContext;
    const { pessoaId } = pessoaDaExportacaoParamSchema.parse(req.params);

    return sendSuccess(
      reply,
      await listarExportacoes({ tenantId, usuarioId: userId, papel: role }, pessoaId),
    );
  });

  app.get(`${base}/:exportacaoId`, opcoes, async (req, reply) => {
    const { tenantId, userId, role } = req.tenantContext;
    const { pessoaId, exportacaoId } = pedidoDaExportacaoParamSchema.parse(req.params);

    return sendSuccess(
      reply,
      await consultarExportacao(
        { tenantId, usuarioId: userId, papel: role },
        pessoaId,
        exportacaoId,
      ),
    );
  });

  app.get(`${base}/:exportacaoId/download`, opcoes, async (req, reply) => {
    const { tenantId, userId, role } = req.tenantContext;
    const { pessoaId, exportacaoId } = pedidoDaExportacaoParamSchema.parse(req.params);

    return sendSuccess(
      reply,
      await baixarExportacao({ tenantId, usuarioId: userId, papel: role }, pessoaId, exportacaoId),
    );
  });
}
