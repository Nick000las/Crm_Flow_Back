/**
 * @file Rotas administrativas de tenant (Bloco 1.1.5) — não são produto de nenhum módulo, por
 * isso moram em api/routes/ e não em modules/.
 */
import { z } from 'zod';

import { authenticateHook, requireRole } from '#core/auth/rbac.js';
import { calcularOnboarding, resumosDosTenants } from '#core/onboarding/onboarding.js';
import { listarPagamentosAdmin, registrarPagamentoManual } from '#core/tenant/cobranca.js';
import { listarCatalogoFeatures, TenantManagement } from '#core/tenant/management.js';
import { provisionarTenant } from '#core/tenant/provisioning.js';
import {
  FORMA_PAGAMENTO,
  FUSO_HORARIO_PADRAO,
  HTTP_STATUS,
  MOTIVO_ALTERACAO_TENANT,
  ORIGEM_COBRANCA,
  TENANT_STATUS,
} from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';
import { diaCivilNoFuso, diaIsoSchema, fusoHorarioSchema } from '#shared/validators/index.js';

const criarTenantBodySchema = z.object({
  nome: z.string().min(1),
  subdomain: z
    .string()
    .min(1)
    .regex(/^[a-z0-9-]+$/),
  owner: z.object({
    nome: z.string().min(1),
    // e-mail é único globalmente via índice case-insensitive (migration
    // 0003) — normaliza na escrita pra bater com a busca do login (mode:
    // 'insensitive'), mesmo padrão de login.schema.js.
    email: z
      .string()
      .email()
      .transform((email) => email.toLowerCase()),
  }),
  modulosContratados: z.array(z.string()).min(1),
});

const idParamSchema = z.object({ id: z.string().uuid() });

const moduleKeyParamSchema = z.object({ id: z.string().uuid(), moduleKey: z.string().min(1) });

// .strict() — rejeita campos desconhecidos no body, ex: status ou subdomain
// enviados por engano aqui. Essas duas mudanças têm rota própria, de propósito.
const atualizarTenantBodySchema = z
  .object({
    nome: z.string().min(1).optional(),
    dominioCustomizado: z.string().min(1).optional(),
    temaJson: z.record(z.unknown()).optional(),
    dataRegion: z.string().min(1).optional(),
    retencaoConversaMeses: z.coerce.number().int().positive().optional(),
    fusoHorario: fusoHorarioSchema.optional(),
  })
  .strict();

// M1: toda troca de status ou de origem da cobrança leva motivo (decisão do dono, 10/12).
const motivoSchema = z
  .string()
  .trim()
  .min(
    MOTIVO_ALTERACAO_TENANT.MIN,
    `O motivo precisa de ${MOTIVO_ALTERACAO_TENANT.MIN} caracteres ou mais`,
  )
  .max(
    MOTIVO_ALTERACAO_TENANT.MAX,
    `O motivo pode ter até ${MOTIVO_ALTERACAO_TENANT.MAX} caracteres`,
  );

const atualizarStatusBodySchema = z.object({
  status: z.enum(Object.values(TENANT_STATUS)),
  motivo: motivoSchema,
});

// M6: o fim do trial, em dia civil do fuso do tenant, com motivo (como o status).
const atualizarTrialBodySchema = z.object({
  trialAte: diaIsoSchema,
  motivo: motivoSchema,
});

// M6.4: e-mails escritos à mão por dia. O teto é o do CHECK da migration 0130; 0 bloqueia.
const LIMITE_EMAILS_MAX = 100_000;
const atualizarLimiteEmailsBodySchema = z.object({
  limite: z.number().int().min(0).max(LIMITE_EMAILS_MAX),
  motivo: motivoSchema,
});

const atualizarOrigemBodySchema = z.object({
  origemCobranca: z.enum(Object.values(ORIGEM_COBRANCA)),
  motivo: motivoSchema,
});

const OBSERVACAO_MAX = 1000;
// `cobrancas.valor_centavos` é INTEGER (0001): acima disso o banco recusaria com 500.
const VALOR_CENTAVOS_MAX = 2_147_483_647;

// Ajustes do M1 (dono, 10/12, padrão de mercado): o pagamento registra um
// fato, então não pode ter data futura (o "hoje" é o dia civil da
// plataforma); pago antes ou depois do vencimento vale. `ignorarDuplicados`:
// o MASTER viu o aviso de possível duplicado (409 DUPLICATE_WARNING) e
// confirmou, como no lead do CRM.
const pagamentoManualBodySchema = z.object({
  valorCentavos: z.number().int().positive().max(VALOR_CENTAVOS_MAX),
  pagoEm: diaIsoSchema.refine(
    (dia) => dia <= diaCivilNoFuso(new Date(), FUSO_HORARIO_PADRAO),
    'A data do pagamento não pode estar no futuro',
  ),
  vencimento: diaIsoSchema,
  forma: z.enum(Object.values(FORMA_PAGAMENTO)),
  observacao: z.string().trim().max(OBSERVACAO_MAX).optional(),
  ignorarDuplicados: z.boolean().optional(),
});

// Lista vazia é válida: desliga todas as flags do tenant (kill switch).
const atualizarFeaturesBodySchema = z.object({
  features: z.array(z.string().min(1)),
});

const atualizarModulosBodySchema = z.object({
  modulosContratados: z.array(z.string()).min(1),
});

/**
 * Rotas administrativas de tenant (Bloco 1.1.5) — não são produto de nenhum
 * módulo, por isso moram em api/routes/ e não em modules/.
 *
 * Protegidas igual a qualquer rota normal: authenticateHook (JWT válido) +
 * requireRole(['MASTER']) (RBAC). Presume que quem chama já é um MASTER
 * autenticado — a própria equipe interna logada no tenant da plataforma.
 *
 * O owner criado em POST /admin/tenants nasce sem senha (fluxo de convite —
 * ver core/auth/login/services/login.service.js): ele recebe um e-mail com
 * código de ativação na primeira tentativa de login, não define senha aqui.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registerAdminTenantRoutes(app) {
  const protegida = { preHandler: [authenticateHook, requireRole(['MASTER'])] };

  app.post('/admin/tenants', protegida, async (req, reply) => {
    const body = criarTenantBodySchema.parse(req.body);
    const resultado = await provisionarTenant(body);

    return sendSuccess(reply, resultado, HTTP_STATUS.CREATED);
  });

  // M3: cada tenant vem com o score do guia e a conclusão, quando houver.
  app.get('/admin/tenants', protegida, async (req, reply) => {
    const tenants = await TenantManagement.listTenants();
    const onboarding = await resumosDosTenants(tenants.map((tenant) => tenant.id));

    return sendSuccess(
      reply,
      tenants.map((tenant) => ({ ...tenant, onboarding: onboarding.get(tenant.id) })),
    );
  });

  app.get('/admin/tenants/:id', protegida, async (req, reply) => {
    const { id } = idParamSchema.parse(req.params);
    const tenant = await TenantManagement.getTenantById(id);

    return sendSuccess(reply, tenant);
  });

  app.put('/admin/tenants/:id', protegida, async (req, reply) => {
    const { id } = idParamSchema.parse(req.params);
    const body = atualizarTenantBodySchema.parse(req.body);
    const tenant = await TenantManagement.atualizarTenant(id, body);

    return sendSuccess(reply, tenant);
  });

  app.put('/admin/tenants/:id/status', protegida, async (req, reply) => {
    const { id } = idParamSchema.parse(req.params);
    const { status, motivo } = atualizarStatusBodySchema.parse(req.body);
    const tenant = await TenantManagement.atualizarStatusTenant(id, {
      status,
      motivo,
      autorId: req.tenantContext.userId,
    });

    return sendSuccess(reply, tenant);
  });

  app.put('/admin/tenants/:id/trial', protegida, async (req, reply) => {
    const { id } = idParamSchema.parse(req.params);
    const { trialAte, motivo } = atualizarTrialBodySchema.parse(req.body);
    const tenant = await TenantManagement.atualizarTrial(id, {
      trialAte,
      motivo,
      autorId: req.tenantContext.userId,
    });

    return sendSuccess(reply, tenant);
  });

  app.put('/admin/tenants/:id/limite-emails', protegida, async (req, reply) => {
    const { id } = idParamSchema.parse(req.params);
    const { limite, motivo } = atualizarLimiteEmailsBodySchema.parse(req.body);
    const tenant = await TenantManagement.atualizarLimiteDeEmails(id, {
      limite,
      motivo,
      autorId: req.tenantContext.userId,
    });

    return sendSuccess(reply, tenant);
  });

  app.put('/admin/tenants/:id/origem-cobranca', protegida, async (req, reply) => {
    const { id } = idParamSchema.parse(req.params);
    const { origemCobranca, motivo } = atualizarOrigemBodySchema.parse(req.body);
    const tenant = await TenantManagement.atualizarOrigemCobranca(id, {
      origemCobranca,
      motivo,
      autorId: req.tenantContext.userId,
    });

    return sendSuccess(reply, tenant);
  });

  app.get('/admin/tenants/:id/onboarding', protegida, async (req, reply) => {
    const { id } = idParamSchema.parse(req.params);

    await TenantManagement.getTenantById(id);

    return sendSuccess(reply, await calcularOnboarding(id));
  });

  app.get('/admin/tenants/:id/alteracoes', protegida, async (req, reply) => {
    const { id } = idParamSchema.parse(req.params);

    return sendSuccess(reply, await TenantManagement.listarAlteracoes(id));
  });

  app.post('/admin/tenants/:id/pagamentos', protegida, async (req, reply) => {
    const { id } = idParamSchema.parse(req.params);
    const pagamento = pagamentoManualBodySchema.parse(req.body);
    const criado = await registrarPagamentoManual(id, {
      ...pagamento,
      autorId: req.tenantContext.userId,
    });

    return sendSuccess(reply, criado, HTTP_STATUS.CREATED);
  });

  app.get('/admin/tenants/:id/pagamentos', protegida, async (req, reply) => {
    const { id } = idParamSchema.parse(req.params);

    return sendSuccess(reply, await listarPagamentosAdmin(id));
  });

  app.put('/admin/tenants/:id/modules', protegida, async (req, reply) => {
    const { id } = idParamSchema.parse(req.params);
    const { modulosContratados } = atualizarModulosBodySchema.parse(req.body);
    const tenant = await TenantManagement.atualizarModulosTenant(id, modulosContratados);

    return sendSuccess(reply, tenant);
  });

  // Catálogo de flags que o MASTER pode ligar — declarado por cada módulo.
  app.get('/admin/features', protegida, async (req, reply) =>
    sendSuccess(reply, listarCatalogoFeatures()),
  );

  app.put('/admin/tenants/:id/features', protegida, async (req, reply) => {
    const { id } = idParamSchema.parse(req.params);
    const { features } = atualizarFeaturesBodySchema.parse(req.body);
    const ligadas = await TenantManagement.atualizarFeaturesTenant(id, features);

    return sendSuccess(reply, { features: ligadas });
  });

  app.delete('/admin/tenants/:id/modules/:moduleKey', protegida, async (req, reply) => {
    const { id, moduleKey } = moduleKeyParamSchema.parse(req.params);
    const resultado = await TenantManagement.desligarModuleTenant(id, moduleKey);

    return sendSuccess(reply, resultado);
  });

  app.delete('/admin/tenants/:id', protegida, async (req, reply) => {
    const { id } = idParamSchema.parse(req.params);
    const tenant = await TenantManagement.deleteTenant(id);

    return sendSuccess(reply, tenant);
  });
}
