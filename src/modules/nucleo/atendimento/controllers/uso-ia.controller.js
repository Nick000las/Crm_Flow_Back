/**
 * @file Controller HTTP para consulta e configuração de uso e limites de IA.
 */
import { requireRole } from '#core/auth/rbac.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { sendSuccess } from '#shared/http/response.js';

import { ATENDIMENTO_FEATURES, PAPEIS_DO_USO_DE_IA } from '../constants.js';
import {
  tenantIdParamSchema,
  tetoIaBodySchema,
  usoIaQuerySchema,
} from '../schemas/uso-ia.schema.js';
import {
  definirTetoDeIA,
  listarUsoDasEmpresasParaOMaster,
  obterUsoComPermissao,
} from '../services/uso-ia.service.js';

/**
 * CONTROLLER: uso de IA (C6, B7). HTTP fino.
 *
 * Gestão da empresa (atrás de autenticação e módulo, aplicados pelo app):
 * `GET /atendimento/uso-ia?mes=AAAA-MM`, só DONO e MASTER e só com a flag
 * `atendimento.ia`. Resposta: o uso do mês (total, teto, percentual, por
 * modelo) mais `permitido` e `motivo?` de `podeUsarIA`.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDeUsoIA(app) {
  const opcoes = {
    preHandler: [requireRole(PAPEIS_DO_USO_DE_IA), exigirFeature(ATENDIMENTO_FEATURES.IA)],
  };

  app.get('/atendimento/uso-ia', opcoes, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const { mes } = usoIaQuerySchema.parse(req.query);

    return sendSuccess(reply, await obterUsoComPermissao(tenantId, mes));
  });
}

/**
 * Rotas da equipe da plataforma (`registerAdminRoutes`, sob `/admin`; o app
 * já exige login e MASTER):
 *
 * - `GET /admin/atendimento/uso-ia?mes=`: todas as empresas com o módulo, do
 *   maior uso para o menor, com total, teto, percentual e `permitido`.
 * - `PUT /admin/tenants/:tenantId/atendimento/teto-ia` com `{ tetoCentavos }`
 *   (inteiro >= 0, ou `null` = sem teto = IA bloqueada): grava e devolve o
 *   uso do mês. Empresa inexistente: 404.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasAdminDeUsoIA(app) {
  app.get('/atendimento/uso-ia', async (req, reply) => {
    const { mes } = usoIaQuerySchema.parse(req.query);

    return sendSuccess(reply, await listarUsoDasEmpresasParaOMaster(mes));
  });

  app.put('/tenants/:tenantId/atendimento/teto-ia', async (req, reply) => {
    const { tenantId } = tenantIdParamSchema.parse(req.params);
    const { tetoCentavos } = tetoIaBodySchema.parse(req.body);
    const resposta = await definirTetoDeIA({
      tenantId,
      tetoCentavos,
      usuarioId: req.tenantContext.userId,
    });

    return sendSuccess(reply, resposta);
  });
}
