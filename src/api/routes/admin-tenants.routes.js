/**
 * @file Rotas administrativas de tenant (Bloco 1.1.5) — não são produto de nenhum módulo, por
 * isso moram em api/routes/ e não em modules/.
 */
import { z } from 'zod';

import { authenticateHook, requireRole } from '#core/auth/rbac.js';
import { listarCatalogoFeatures, TenantManagement } from '#core/tenant/management.js';
import { provisionarTenant } from '#core/tenant/provisioning.js';
import { HTTP_STATUS, LIST_LIMITS, TENANT_STATUS, TEXT_LIMITS } from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';
import { fusoHorarioSchema } from '#shared/validators/index.js';

/** Texto obrigatório com teto e mensagem do campo. */
const texto = (obrigatorio, maximo) =>
  z
    .string({ required_error: obrigatorio, invalid_type_error: obrigatorio })
    .min(TEXT_LIMITS.NON_EMPTY_MIN_LENGTH, obrigatorio)
    .max(maximo, `Use até ${maximo} caracteres`);

const modulos = z
  .array(texto('Módulo inválido', TEXT_LIMITS.CHAVE), {
    required_error: 'Escolha os módulos contratados',
    invalid_type_error: 'Escolha os módulos contratados',
  })
  .min(1, 'Escolha ao menos um módulo')
  .max(LIST_LIMITS.PEQUENA, `Escolha no máximo ${LIST_LIMITS.PEQUENA} módulos`);

const criarTenantBodySchema = z.object({
  nome: texto('Informe o nome da empresa', TEXT_LIMITS.TEXTO_CURTO),
  subdomain: texto('Informe o subdomínio', TEXT_LIMITS.CHAVE).regex(
    /^[a-z0-9-]+$/,
    'Use só letras minúsculas, números e hífen no subdomínio',
  ),
  owner: z.object({
    nome: texto('Informe o nome do responsável', TEXT_LIMITS.TEXTO_CURTO),
    // e-mail é único globalmente via índice case-insensitive (migration
    // 0003) — normaliza na escrita pra bater com a busca do login (mode:
    // 'insensitive'), mesmo padrão de login.schema.js.
    email: texto('Informe o e-mail do responsável', TEXT_LIMITS.EMAIL)
      .email('Informe um e-mail válido')
      .transform((email) => email.toLowerCase()),
  }),
  modulosContratados: modulos,
});

const idDoTenant = z.string().uuid('Empresa inválida');

const idParamSchema = z.object({ id: idDoTenant });

const moduleKeyParamSchema = z.object({
  id: idDoTenant,
  moduleKey: texto('Informe o módulo', TEXT_LIMITS.CHAVE),
});

const temaSchema = z
  .record(z.string().max(TEXT_LIMITS.CHAVE, 'Nome de item do tema longo demais'), z.unknown())
  .refine(
    (tema) => Object.keys(tema).length <= LIST_LIMITS.MEDIA,
    `O tema aceita no máximo ${LIST_LIMITS.MEDIA} itens`,
  );

// .strict() — rejeita campos desconhecidos no body, ex: status ou subdomain
// enviados por engano aqui. Essas duas mudanças têm rota própria, de propósito.
const atualizarTenantBodySchema = z
  .object({
    nome: texto('Informe o nome da empresa', TEXT_LIMITS.TEXTO_CURTO).optional(),
    dominioCustomizado: texto('Informe o domínio', TEXT_LIMITS.TEXTO_CURTO).optional(),
    temaJson: temaSchema.optional(),
    dataRegion: texto('Informe a região dos dados', TEXT_LIMITS.CHAVE).optional(),
    retencaoConversaMeses: z.coerce.number().int().positive().optional(),
    fusoHorario: fusoHorarioSchema.optional(),
  })
  .strict();

const atualizarStatusBodySchema = z.object({
  status: z.enum(Object.values(TENANT_STATUS)),
});

// Lista vazia é válida: desliga todas as flags do tenant (kill switch).
const atualizarFeaturesBodySchema = z.object({
  features: z
    .array(texto('Recurso inválido', TEXT_LIMITS.CHAVE))
    .max(LIST_LIMITS.MEDIA, `Escolha no máximo ${LIST_LIMITS.MEDIA} recursos`),
});

const atualizarModulosBodySchema = z.object({ modulosContratados: modulos });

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

  app.get('/admin/tenants', protegida, async (req, reply) => {
    const tenants = await TenantManagement.listTenants();

    return sendSuccess(reply, tenants);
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
    const { status } = atualizarStatusBodySchema.parse(req.body);
    const tenant = await TenantManagement.atualizarStatusTenant(id, status);

    return sendSuccess(reply, tenant);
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
