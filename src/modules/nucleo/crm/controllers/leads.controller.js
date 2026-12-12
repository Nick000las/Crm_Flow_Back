/**
 * @file CONTROLLER: HTTP fino. NUNCA importa nada de `adapters/`. O papel do token vai pros
 * services (`{ papel: role }`): com a flag `crm.permissoes` (M13), o OPERADOR não lê campo
 * oculto nem escreve campo "só ver"/oculto. DONO e MASTER ignoram.
 */
import { requireRole } from '#core/auth/rbac.js';
import { ROTA_DE_LEITURA } from '#core/impersonacao/constants.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { ROTA_DA_JANELA_DE_EXPORTACAO } from '#core/tenant/status-acesso.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';

import { CRM_FEATURES, PAPEIS_GESTAO } from '../constants.js';
import { contextoCamposQuerySchema } from '../schemas/configuracoes.schema.js';
import {
  atualizarLeadBodySchema,
  checarDuplicadosBodySchema,
  criarLeadBodySchema,
  leadIdParamSchema,
  mesclarLeadsBodySchema,
} from '../schemas/leads.schema.js';
import { editarEmMassaBodySchema } from '../schemas/leads-bulk.schema.js';
import {
  listarLeadsQuerySchema,
  pesquisarLeadsBodySchema,
} from '../schemas/leads-search.schema.js';
import {
  arquivarLead,
  desarquivarLead,
  excluirLead,
  restaurarLead,
} from '../services/arquivo.service.js';
import {
  atualizarLeadExistente,
  buscarLeadFormatado,
  checarDuplicados,
  listarCamposDoTenant,
  pesquisarLeads,
  registrarNovoLead,
} from '../services/leads.service.js';
import { editarLeadsEmMassa } from '../services/leads-bulk.service.js';
import { mesclarLeads } from '../services/mesclagem.service.js';

/**
 * CONTROLLER: HTTP fino. NUNCA importa nada de `adapters/`.
 *
 * O papel do token vai pros services (`{ papel: role }`): com a flag
 * `crm.permissoes` (M13), o OPERADOR não lê campo oculto nem escreve campo
 * "só ver"/oculto. DONO e MASTER ignoram.
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasLeads(app) {
  app.get('/crm/leads', async (req, reply) => {
    const { tenantId, role } = req.tenantContext;
    // Mesma implementação do /search (sem filtro), paginada.
    const paginacao = listarLeadsQuerySchema.parse(req.query);

    return sendSuccess(
      reply,
      await pesquisarLeads(tenantId, { filtros: [], paginacao }, { papel: role }),
    );
  });

  app.post('/crm/leads', async (req, reply) => {
    const { tenantId, userId, role } = req.tenantContext;
    const body = criarLeadBodySchema.parse(req.body);
    const lead = await registrarNovoLead(tenantId, body, userId, { papel: role });

    return sendSuccess(reply, lead, HTTP_STATUS.CREATED);
  });

  // Campos ativos do tenant (Camada 1 + Camada 2 visível + Camada 3), fonte
  // única pra formulário, filtro e mapeamento de import/export.
  // `?contexto=create_form|detail|table|filter` (M2) devolve só os visíveis
  // naquela tela; sem ele, todos os que aparecem em algum contexto.
  // Registrada antes de `/crm/leads/:id` só por legibilidade — rota
  // estática já tem precedência no roteador do Fastify.
  app.get('/crm/leads/fields', { config: ROTA_DA_JANELA_DE_EXPORTACAO }, async (req, reply) => {
    const { tenantId, role } = req.tenantContext;
    const { contexto } = contextoCamposQuerySchema.parse(req.query);

    return sendSuccess(reply, await listarCamposDoTenant(tenantId, contexto, { papel: role }));
  });

  // POST (não GET): filtro combinado com campos customizados não cabe bem
  // em query string (docs/produto/crm-busca-e-dados-em-massa.md).
  app.post('/crm/leads/search', { config: ROTA_DE_LEITURA }, async (req, reply) => {
    const { tenantId, role } = req.tenantContext;
    const body = pesquisarLeadsBodySchema.parse(req.body ?? {});

    return sendSuccess(reply, await pesquisarLeads(tenantId, body, { papel: role }));
  });

  // Checagem ao vivo de duplicidade (M7) — não salva. Sem `crm.duplicidade`,
  // responde sempre lista vazia (o form não precisa saber da flag).
  app.post('/crm/leads/duplicados', async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const body = checarDuplicadosBodySchema.parse(req.body ?? {});

    return sendSuccess(reply, await checarDuplicados(tenantId, body));
  });

  // Mesclagem (M7): só DONO/MASTER (as atividades mudam de lead; difícil de
  // desfazer). Papel conferido antes da flag, como nas outras rotas de gestão.
  app.post(
    '/crm/leads/merge',
    { preHandler: [requireRole(PAPEIS_GESTAO), exigirFeature(CRM_FEATURES.DUPLICIDADE)] },
    async (req, reply) => {
      const { tenantId, userId } = req.tenantContext;
      const body = mesclarLeadsBodySchema.parse(req.body);

      return sendSuccess(reply, await mesclarLeads(tenantId, body, userId));
    },
  );

  // Edição em massa (M10): qualquer papel, como o PUT de um lead. Responde
  // 200 com o relatório por lead mesmo se alguns falharem.
  app.patch(
    '/crm/leads/bulk',
    { preHandler: [exigirFeature(CRM_FEATURES.MASSA)] },
    async (req, reply) => {
      const { tenantId, userId, role } = req.tenantContext;
      const body = editarEmMassaBodySchema.parse(req.body);

      return sendSuccess(reply, await editarLeadsEmMassa(tenantId, body, userId, { papel: role }));
    },
  );

  app.get('/crm/leads/:id', async (req, reply) => {
    const { tenantId, role } = req.tenantContext;
    const { id: leadId } = leadIdParamSchema.parse(req.params);

    return sendSuccess(reply, await buscarLeadFormatado(tenantId, leadId, { papel: role }));
  });

  app.put('/crm/leads/:id', async (req, reply) => {
    const { tenantId, userId, role } = req.tenantContext;
    const { id: leadId } = leadIdParamSchema.parse(req.params);
    const body = atualizarLeadBodySchema.parse(req.body);

    return sendSuccess(
      reply,
      await atualizarLeadExistente(tenantId, leadId, body, userId, { papel: role }),
    );
  });

  // "Excluir" é sempre lixeira (M5), com ou sem a flag: sem ela só não há
  // tela pra restaurar, e a purga apaga depois do prazo.
  app.delete('/crm/leads/:id', async (req, reply) => {
    const { tenantId, userId } = req.tenantContext;
    const { id: leadId } = leadIdParamSchema.parse(req.params);

    return sendSuccess(reply, await excluirLead(tenantId, leadId, userId));
  });

  // Arquivo e lixeira (M5), atrás de `crm.arquivo`. Respondem o lead formatado.
  const comArquivo = { preHandler: [exigirFeature(CRM_FEATURES.ARQUIVO)] };
  const acoes = [
    ['arquivar', arquivarLead],
    ['desarquivar', desarquivarLead],
    ['restaurar', restaurarLead],
  ];

  for (const [acao, executar] of acoes) {
    app.post(`/crm/leads/:id/${acao}`, comArquivo, async (req, reply) => {
      const { tenantId, userId, role } = req.tenantContext;
      const { id: leadId } = leadIdParamSchema.parse(req.params);

      return sendSuccess(reply, await executar(tenantId, leadId, userId, { papel: role }));
    });
  }
}
