/**
 * @file Rotas da impersonação do suporte (M4 da sprint de negócio): o MASTER pede e abre a
 * sessão; o DONO aprova, recusa, revoga e lê a trilha. Do core: vale para todo tenant.
 */
import { z } from 'zod';

import { dadosDaRequisicao, registrarAcesso } from '#core/acessos/acessos.js';
import { ESCOPO_ACESSO, EVENTO_ACESSO } from '#core/acessos/constants.js';
import { signImpersonationToken } from '#core/auth/jwt.js';
import { authenticateHook, requireRole } from '#core/auth/rbac.js';
import {
  LIMITES_IMPERSONACAO,
  MODO_IMPERSONACAO,
  ROTA_BLOQUEADA_NA_IMPERSONACAO,
} from '#core/impersonacao/constants.js';
import {
  abrirSessao,
  buscarParaMaster,
  cancelarImpersonacao,
  encerrarImpersonacao,
  listarDoTenant,
  responderImpersonacao,
  revogarImpersonacao,
  solicitarImpersonacao,
  trilhaDaImpersonacao,
  trilhaParaMaster,
} from '#core/impersonacao/impersonacao.js';
import { TenantManagement } from '#core/tenant/management.js';
import { HTTP_STATUS, MOTIVO_ALTERACAO_TENANT, ROLES } from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';

const idParamSchema = z.object({ id: z.string().uuid() });

const duracaoSchema = z
  .number()
  .int()
  .min(
    LIMITES_IMPERSONACAO.DURACAO_MIN_MINUTOS,
    `A duração mínima é de ${LIMITES_IMPERSONACAO.DURACAO_MIN_MINUTOS} minutos`,
  )
  .max(LIMITES_IMPERSONACAO.DURACAO_MAX_MINUTOS, 'A duração máxima é de 24 horas');

const modoSchema = z.enum(
  /** @type {[string, ...string[]]} */ (Object.values(MODO_IMPERSONACAO)),
);

const MAX_MODULOS_SENSIVEIS = 10;

const modulosSensiveisSchema = z
  .array(z.string().trim().min(1, 'Informe a chave do módulo'))
  .max(MAX_MODULOS_SENSIVEIS, 'Módulos demais');

const pedidoBodySchema = z.object({
  motivo: z
    .string()
    .trim()
    .min(
      MOTIVO_ALTERACAO_TENANT.MIN,
      `O motivo precisa de ${MOTIVO_ALTERACAO_TENANT.MIN} caracteres ou mais`,
    )
    .max(
      MOTIVO_ALTERACAO_TENANT.MAX,
      `O motivo pode ter até ${MOTIVO_ALTERACAO_TENANT.MAX} caracteres`,
    ),
  modo: modoSchema,
  duracaoMinutos: duracaoSchema,
  // À parte (decisão do dono, 20/12): os módulos sensíveis que o suporte quer ver, ex. o financeiro.
  modulosSensiveis: modulosSensiveisSchema.default([]),
});

// Sem campo: aprova o que foi pedido. O DONO só reduz (regras.js).
const aprovacaoBodySchema = z
  .object({
    modo: modoSchema.optional(),
    duracaoMinutos: duracaoSchema.optional(),
    modulosSensiveis: modulosSensiveisSchema.optional(),
  })
  .strict();

const paginaQuerySchema = z.object({
  pagina: z.coerce.number().int().positive().default(1),
  tamanho: z.coerce
    .number()
    .int()
    .positive()
    .max(LIMITES_IMPERSONACAO.ACOES_POR_PAGINA_MAX)
    .default(LIMITES_IMPERSONACAO.ACOES_POR_PAGINA_MAX),
});

/**
 * Decisões do dono (11/12): só o MASTER pede e abre; só o DONO responde,
 * revoga e lê a trilha (OPERADOR 403). Aprovar, recusar e revogar são
 * bloqueados na própria sessão de suporte: o suporte nunca decide o próprio
 * acesso.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registerImpersonacaoRoutes(app) {
  const soMaster = { preHandler: [authenticateHook, requireRole([ROLES.MASTER])] };
  const soDono = { preHandler: [authenticateHook, requireRole([ROLES.DONO])] };
  const respostaDoDono = { ...soDono, config: ROTA_BLOQUEADA_NA_IMPERSONACAO };

  app.post('/admin/tenants/:id/impersonacoes', soMaster, async (req, reply) => {
    const { id: tenantId } = idParamSchema.parse(req.params);
    const body = pedidoBodySchema.parse(req.body);

    // 404 para tenant que não existe, antes de gravar.
    await TenantManagement.getTenantById(tenantId);

    const pedido = await solicitarImpersonacao({
      tenantId,
      masterId: req.tenantContext.userId,
      ...body,
    });

    return sendSuccess(reply, pedido, HTTP_STATUS.CREATED);
  });

  app.get('/admin/tenants/:id/impersonacoes', soMaster, async (req, reply) => {
    const { id: tenantId } = idParamSchema.parse(req.params);

    await TenantManagement.getTenantById(tenantId);

    return sendSuccess(reply, await listarDoTenant(tenantId));
  });

  app.get('/admin/impersonacoes/:id', soMaster, async (req, reply) => {
    const { id } = idParamSchema.parse(req.params);

    return sendSuccess(reply, await buscarParaMaster(id));
  });

  // Token da sessão: até 15 min, nunca além do fim aprovado. Para continuar,
  // o MASTER chama de novo (não há refresh).
  app.post('/admin/impersonacoes/:id/sessao', soMaster, async (req, reply) => {
    const { id } = idParamSchema.parse(req.params);
    const sessao = await abrirSessao({ id, masterId: req.tenantContext.userId });

    await registrarAcesso({
      ...dadosDaRequisicao(req),
      evento: EVENTO_ACESSO.IMPERSONACAO_INICIO,
      tenantId: sessao.tenantContext.tenantId,
      usuarioId: req.tenantContext.userId,
      escopo: ESCOPO_ACESSO.ADMIN,
      impersonacaoId: id,
    });

    return sendSuccess(reply, {
      accessToken: signImpersonationToken(app, sessao.tenantContext, sessao.segundos),
      expiraEm: sessao.expiraEm,
      modo: sessao.modo,
      tenantId: sessao.tenantContext.tenantId,
    });
  });

  app.post('/admin/impersonacoes/:id/cancelar', soMaster, async (req, reply) => {
    const { id } = idParamSchema.parse(req.params);

    return sendSuccess(reply, await cancelarImpersonacao({ id, masterId: req.tenantContext.userId }));
  });

  app.post('/admin/impersonacoes/:id/encerrar', soMaster, async (req, reply) => {
    const { id } = idParamSchema.parse(req.params);

    return sendSuccess(reply, await encerrarImpersonacao({ id, masterId: req.tenantContext.userId }));
  });

  app.get('/admin/impersonacoes/:id/acoes', soMaster, async (req, reply) => {
    const { id } = idParamSchema.parse(req.params);

    return sendSuccess(reply, await trilhaParaMaster(id, paginaQuerySchema.parse(req.query)));
  });

  app.get('/impersonacoes', soDono, async (req, reply) =>
    sendSuccess(reply, await listarDoTenant(req.tenantContext.tenantId)),
  );

  app.post('/impersonacoes/:id/aprovar', respostaDoDono, async (req, reply) => {
    const { id } = idParamSchema.parse(req.params);
    const ajuste = aprovacaoBodySchema.parse(req.body ?? {});
    const { tenantId, userId } = req.tenantContext;

    return sendSuccess(
      reply,
      await responderImpersonacao({ tenantId, id, donoId: userId, aprovar: true, ...ajuste }),
    );
  });

  app.post('/impersonacoes/:id/recusar', respostaDoDono, async (req, reply) => {
    const { id } = idParamSchema.parse(req.params);
    const { tenantId, userId } = req.tenantContext;

    return sendSuccess(
      reply,
      await responderImpersonacao({ tenantId, id, donoId: userId, aprovar: false }),
    );
  });

  app.post('/impersonacoes/:id/revogar', respostaDoDono, async (req, reply) => {
    const { id } = idParamSchema.parse(req.params);
    const { tenantId, userId } = req.tenantContext;

    return sendSuccess(reply, await revogarImpersonacao({ tenantId, id, donoId: userId }));
  });

  app.get('/impersonacoes/:id/acoes', soDono, async (req, reply) => {
    const { id } = idParamSchema.parse(req.params);

    return sendSuccess(
      reply,
      await trilhaDaImpersonacao(req.tenantContext.tenantId, id, paginaQuerySchema.parse(req.query)),
    );
  });
}
