/**
 * @file CONTROLLER: lembretes de tarefas do CRM por e-mail (M6.2) — configuração do e-mail para
 * respostas, regras por tipo de tarefa (DONO/MASTER), histórico de envios da tarefa (quem vê a
 * pessoa, D4) e rota pública de descadastro por link assinado.
 */
import { requireRole } from '#core/auth/rbac.js';
import { ROTA_BLOQUEADA_NA_IMPERSONACAO } from '#core/impersonacao/constants.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';

import { CRM_FEATURES, PAPEIS_GESTAO } from '../constants.js';
import { atividadeParamSchema } from '../schemas/atividades.schema.js';
import {
  criarRegraLembreteBodySchema,
  descadastroLembreteBodySchema,
  editarRegraLembreteBodySchema,
  regraLembreteIdParamSchema,
  salvarConfigLembretesBodySchema,
} from '../schemas/lembretes.schema.js';
import {
  atualizarRegraDeLembrete,
  criarRegraDeLembrete,
  descadastrarEmailPorLink,
  listarHistoricoDeLembretes,
  obterConfiguracoesDeLembretes,
  removerRegraDeLembrete,
  salvarEmailRespostaDeLembretes,
} from '../services/lembretes.service.js';

/**
 * Rotas autenticadas de lembretes (dentro do módulo CRM).
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasLembretes(app) {
  // O suporte (impersonação) só lê: o Reply-To e as regras mandam e-mail em nome do tenant.
  const apenasGestao = {
    preHandler: [requireRole(PAPEIS_GESTAO)],
    config: ROTA_BLOQUEADA_NA_IMPERSONACAO,
  };
  const comAtividades = { preHandler: [exigirFeature(CRM_FEATURES.ATIVIDADES)] };

  app.get('/crm/configuracoes/lembretes', async (req, reply) => {
    const { tenantId, role } = req.tenantContext;

    // Os templates são de quem monta as regras; o OPERADOR só lê as regras.
    return sendSuccess(
      reply,
      await obterConfiguracoesDeLembretes(tenantId, {
        incluirTemplates: PAPEIS_GESTAO.includes(role),
      }),
    );
  });

  app.put('/crm/configuracoes/lembretes', apenasGestao, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const body = salvarConfigLembretesBodySchema.parse(req.body);

    return sendSuccess(
      reply,
      await salvarEmailRespostaDeLembretes(tenantId, body, app.config?.EMAIL_DOMINIO_ENTRADA),
    );
  });

  app.post('/crm/configuracoes/lembretes/regras', apenasGestao, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const body = criarRegraLembreteBodySchema.parse(req.body);

    return sendSuccess(reply, await criarRegraDeLembrete(tenantId, body), HTTP_STATUS.CREATED);
  });

  app.put('/crm/configuracoes/lembretes/regras/:id', apenasGestao, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const { id } = regraLembreteIdParamSchema.parse(req.params);
    const body = editarRegraLembreteBodySchema.parse(req.body);

    return sendSuccess(reply, await atualizarRegraDeLembrete(tenantId, id, body));
  });

  app.delete('/crm/configuracoes/lembretes/regras/:id', apenasGestao, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const { id } = regraLembreteIdParamSchema.parse(req.params);

    return sendSuccess(reply, await removerRegraDeLembrete(tenantId, id));
  });

  // Sob `/crm/leads/:id/...`: o `visibilidade.hook.js` já aplica D4 automaticamente.
  app.get('/crm/leads/:id/atividades/:atividadeId/lembretes', comAtividades, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const { id: leadId, atividadeId } = atividadeParamSchema.parse(req.params);

    return sendSuccess(reply, await listarHistoricoDeLembretes(tenantId, leadId, atividadeId));
  });
}

/**
 * Rota pública (sem login, sob o prefixo `/public` de `registerPublicRoutes`)
 * para descadastro de e-mail por contato via link assinado.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasPublicasLembretes(app) {
  app.post('/crm/lembretes/descadastro', async (req, reply) => {
    const { token } = descadastroLembreteBodySchema.parse(req.body ?? {});

    return sendSuccess(reply, await descadastrarEmailPorLink(token));
  });
}
