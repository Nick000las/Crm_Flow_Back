/**
 * @file Monta a instância Fastify da API: plugins, CORS, rate limit, rotas de plataforma, módulos e shutdown.
 */
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import Fastify from 'fastify';
import { Redis } from 'ioredis';

import { MODULES } from '#api/modules.js';
import { registerAdminAcessosRoutes } from '#api/routes/admin-acessos.routes.js';
import { registerAdminArmazenamentoRoutes } from '#api/routes/admin-armazenamento.routes.js';
import { registerAdminDocumentosLegaisRoutes } from '#api/routes/admin-documentos-legais.routes.js';
import { registerAdminTenantRoutes } from '#api/routes/admin-tenants.routes.js';
import { registerAnonimizacoesRoutes } from '#api/routes/anonimizacoes.routes.js';
import { registerAssistenteRoutes } from '#api/routes/assistente.routes.js';
import { registerAuthRoutes } from '#api/routes/auth.routes.js';
import { registerContaRoutes } from '#api/routes/conta.routes.js';
import { registerHealthRoutes } from '#api/routes/health.routes.js';
import { registerImpersonacaoRoutes } from '#api/routes/impersonacao.routes.js';
import { registerLegalRoutes } from '#api/routes/legal.routes.js';
import { registerNotificacoesRoutes } from '#api/routes/notificacoes.routes.js';
import { registerOnboardingRoutes } from '#api/routes/onboarding.routes.js';
import { registerRegrasRoutes } from '#api/routes/regras.routes.js';
import { registerAdminStatusRoutes, registerStatusPublicRoutes } from '#api/routes/status.routes.js';
import { configurarArmazenamento } from '#core/armazenamento/armazenamento.js';
import { registerJwt } from '#core/auth/plugin.js';
import { authenticateHook, requireRole } from '#core/auth/rbac.js';
import { encerrarCache } from '#core/cache/cache.js';
import { encerrarContadores } from '#core/cache/contador-janela.js';
import { loadEnv, parseCorsOrigins } from '#core/config/env.js';
import { disconnectDatabase } from '#core/db/tenantClient.js';
import { AppError } from '#core/errors/app-error.js';
import { registerErrorHandlers } from '#core/errors/error-handler.js';
import { rotaDeModuloSensivel } from '#core/impersonacao/constants.js';
import { acaoDaRequisicao, registrarAcao } from '#core/impersonacao/impersonacao.js';
import { assertProvedoresValidos } from '#core/quadros/registro.js';
import { registerRealtime } from '#core/realtime/socket-server.js';
import { registrarModulos } from '#core/registry/modules.js';
import { assertTiposDeRegraValidos } from '#core/regras/registro.js';
import { registrarAvisosPorEmail } from '#core/status/avisos.js';
import { exigirModuloAtivo } from '#core/tenant/module-access.js';
import { assertModule } from '#core/types/module.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

/** Prefixo das rotas sem login (`Module.registerPublicRoutes`). */
export const PREFIXO_PUBLICO = '/public';

/** Limite por IP em todo `/public`; cada rota pode somar o seu (ex.: por link). */
const MAX_PUBLICO_POR_IP = 120;

export const LIMITE_PUBLICO = Object.freeze({ POR_IP: MAX_PUBLICO_POR_IP, JANELA: '1 minute' });

/** Prefixo das rotas da equipe da plataforma de cada módulo (`Module.registerAdminRoutes`). */
export const PREFIXO_ADMIN = '/admin';

/** Prefixo das rotas chamadas por serviço de fora (`Module.registerWebhooks`). */
export const PREFIXO_WEBHOOKS = '/webhooks';

/**
 * Limite por IP em todo `/webhooks`: a Meta manda de poucos IPs e em rajada
 * (C8), então é bem maior que o do `/public`. Corpo até 1 MB.
 */
const MAX_WEBHOOKS_POR_IP = 1200;
const BYTES_POR_KB = 1024;

export const LIMITE_WEBHOOKS = Object.freeze({
  POR_IP: MAX_WEBHOOKS_POR_IP,
  JANELA: '1 minute',
  CORPO_BYTES: BYTES_POR_KB * BYTES_POR_KB,
});

const REDIS_TIMEOUT_MS = 2000;

/**
 * Opções da instância Fastify conforme a config (exportada para o teste de
 * encerramento rodar sem Redis).
 *
 * @param {ReturnType<typeof loadEnv>} config
 * @param {boolean | object} logger
 * @returns {import('fastify').FastifyServerOptions}
 */
export function opcoesDoFastify(config, logger) {
  return {
    logger,
    // `TRUST_PROXY` (env.js): com proxy confiável, `request.ip` vem do
    // `x-forwarded-for` — é o IP que os limites por IP usam.
    trustProxy: config.TRUST_PROXY ?? false,
    // O watcher deve reiniciar sem ficar preso em conexões HTTP do navegador.
    // Produção preserva o encerramento gracioso de requisições em andamento.
    ...(config.NODE_ENV === 'development' && { forceCloseConnections: true }),
  };
}

/**
 * Application factory: não abre portas e pode ser usada em testes com inject().
 *
 * @param {{ config?: ReturnType<typeof loadEnv>, logger?: boolean | object }} [options]
 * @returns {Promise<import('fastify').FastifyInstance>}
 */
export async function buildApp(options = {}) {
  const config = options.config ?? loadEnv();
  const app = Fastify(opcoesDoFastify(config, comUrlSegura(options.logger ?? false)));

  app.decorate('config', config);
  app.decorateRequest('tenantContext', null);

  app.register(cookie);

  app.register(cors, {
    origin: parseCorsOrigins(config.CORS_ORIGIN),
    credentials: true,
    // @fastify/cors, ao contrário do pacote `cors` genérico, tem default
    // restrito a 'GET,HEAD,POST' — sem isso, todo PUT/DELETE da API (ex:
    // /auth/mfa, /admin/tenants/:id) é barrado no preflight pelo navegador.
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'],
    // Front em outra origem só lê cabeçalhos fora da lista segura do CORS se
    // forem expostos: Retry-After (429 do login e do formulário público) e
    // Content-Disposition (nome do arquivo da exportação).
    exposedHeaders: ['Retry-After', 'Content-Disposition'],
  });

  registerJwt(app, config);
  registerErrorHandlers(app);
  registrarTrilhaDeSuporte(app);
  await registerRealtime(app);

  const modules = MODULES.map(assertModule);

  assertUniqueModuleKeys(modules);
  assertProvedoresValidos(modules);
  assertTiposDeRegraValidos(modules);
  // O core (provisionamento, flags, reconcile) lê a lista daqui — não
  // pode importar `#api/modules.js`.
  registrarModulos(modules);
  // Provedor de arquivos (C5) pelas `STORAGE_*`; sem elas, `sem_provedor`.
  configurarArmazenamento({ config });

  registerHealthRoutes(app, {
    appName: config.APP_NAME,
    modules: modules.map((module) => module.key),
  });

  registerAuthRoutes(app);
  registerAdminTenantRoutes(app);
  registerAdminArmazenamentoRoutes(app);
  registerNotificacoesRoutes(app);
  registerContaRoutes(app);
  registerAdminDocumentosLegaisRoutes(app);
  registerLegalRoutes(app);
  registerOnboardingRoutes(app);
  registerRegrasRoutes(app);
  registerAssistenteRoutes(app);
  registerAnonimizacoesRoutes(app);
  registerImpersonacaoRoutes(app);
  registerAdminAcessosRoutes(app);
  registerAdminStatusRoutes(app);
  await registrarPaginaDeStatus(app, config);

  await registrarRotasDeAdmin(app, modules);
  await registrarRotasPublicas(app, modules, config);
  await registrarWebhooks(app, modules, config);

  for (const module of modules) {
    app.log.info?.({ module: module.key }, `Registrando módulo: ${module.name}`);

    app.register(
      async (moduleScope) => {
        // Autenticação + módulo contratado valem pra TODA rota de módulo,
        // registrados aqui (antes das rotas) pra nenhum módulo depender de
        // lembrar disso (MASTER_DOCUMENT §1.1.2).
        moduleScope.addHook('preHandler', authenticateHook);
        moduleScope.addHook('preHandler', exigirModuloAtivo(module.key));

        // Módulo sensível (o financeiro): toda rota dele leva a marca que a sessão de suporte
        // confere (`#core/impersonacao`), sem o módulo lembrar de marcar cada uma.
        if (module.sensivelNaImpersonacao) {
          moduleScope.addHook('onRoute', (rota) => {
            rota.config = { ...rota.config, ...rotaDeModuloSensivel(module.key) };
          });
        }

        await module.registerRoutes(moduleScope);
      },
      { name: `module-${module.key}` },
    );
  }

  app.addHook('onClose', async () => {
    await encerrarCache();
    await encerrarContadores();
    await disconnectDatabase();
  });

  await app.ready();

  return app;
}

/**
 * Trilha da impersonação (M4): cada resposta a um token de suporte vira uma
 * linha que o DONO lê, inclusive as recusadas (403). Falha ao gravar não
 * muda a resposta já enviada; vai para o log.
 *
 * @param {import('fastify').FastifyInstance} app
 */
function registrarTrilhaDeSuporte(app) {
  app.addHook('onResponse', async (req, reply) => {
    const ctx = req.tenantContext;

    if (!ctx?.impersonacao) {
      return;
    }

    try {
      await registrarAcao(ctx, acaoDaRequisicao(req, reply.statusCode));
    } catch (erro) {
      req.log.error({ err: erro, impersonacaoId: ctx.impersonacao.id }, 'Trilha do suporte não gravada');
    }
  });
}

/**
 * Rotas de admin dos módulos (`registerAdminRoutes`), sob `/admin`, num
 * escopo próprio: login e papel MASTER em toda rota, e nada de
 * `exigirModuloAtivo` (o MASTER age sobre a empresa que a rota nomeia).
 *
 * @param {import('fastify').FastifyInstance} app
 * @param {import('#core/types/module.js').Module[]} modules
 */
async function registrarRotasDeAdmin(app, modules) {
  const comRotas = modules.filter((module) => module.registerAdminRoutes);

  if (comRotas.length === 0) {
    return;
  }

  await app.register(
    async (admin) => {
      admin.addHook('preHandler', authenticateHook);
      admin.addHook('preHandler', requireRole(['MASTER']));

      for (const module of comRotas) {
        const registrar = /** @type {NonNullable<typeof module.registerAdminRoutes>} */ (
          module.registerAdminRoutes
        );

        await admin.register(async (escopo) => registrar(escopo));
      }
    },
    { prefix: PREFIXO_ADMIN },
  );
}

/**
 * Página de status pública (M4), sob `/public/status`, com o mesmo limite
 * por IP das outras rotas públicas, num escopo à parte (a página pode ir
 * para cache e buscador, ao contrário dos formulários).
 *
 * @param {import('fastify').FastifyInstance} app
 * @param {ReturnType<typeof loadEnv>} config
 */
async function registrarPaginaDeStatus(app, config) {
  // M6: os incidentes também viram e-mail para os inscritos confirmados.
  registrarAvisosPorEmail();

  await app.register(
    async (publico) => {
      await registrarLimitePorIp(publico, config, {
        max: LIMITE_PUBLICO.POR_IP,
        janela: LIMITE_PUBLICO.JANELA,
        nameSpace: 'limite-status-',
        rotulo: 'Limite da página de status sem Redis',
      });

      registerStatusPublicRoutes(publico);
    },
    { prefix: `${PREFIXO_PUBLICO}/status` },
  );
}

/**
 * Rotas sem login dos módulos (`registerPublicRoutes`), sob `/public`, num
 * escopo próprio: sem `authenticateHook` nem `exigirModuloAtivo` (a rota
 * descobre o tenant e confere módulo e flag). Tudo aqui tem limite por IP e
 * resposta que não fica em cache, não vai para buscador e não manda o
 * endereço para outro site.
 *
 * @param {import('fastify').FastifyInstance} app
 * @param {import('#core/types/module.js').Module[]} modules
 * @param {ReturnType<typeof loadEnv>} config
 */
async function registrarRotasPublicas(app, modules, config) {
  const comRotas = modules.filter((module) => module.registerPublicRoutes);

  if (comRotas.length === 0) {
    return;
  }

  await app.register(
    async (publico) => {
      await registrarLimitePorIp(publico, config, {
        max: LIMITE_PUBLICO.POR_IP,
        janela: LIMITE_PUBLICO.JANELA,
        nameSpace: 'limite-publico-',
        rotulo: 'Limite público sem Redis',
      });

      publico.addHook('onSend', async (_request, reply) => {
        reply.header('Cache-Control', 'no-store');
        reply.header('Referrer-Policy', 'no-referrer');
        reply.header('X-Robots-Tag', 'noindex, nofollow');
      });

      for (const module of comRotas) {
        await /** @type {NonNullable<typeof module.registerPublicRoutes>} */ (
          module.registerPublicRoutes
        )(publico);
      }
    },
    { prefix: PREFIXO_PUBLICO },
  );
}

/**
 * Limite por IP de um escopo (`/public`, `/webhooks`), com Redis quando há
 * `REDIS_URL`. Redis fora do ar não derruba a rota: o limite volta quando ele
 * volta (`skipOnError`). Estourou: 429 `RATE_LIMITED`.
 *
 * @param {import('fastify').FastifyInstance} escopo
 * @param {ReturnType<typeof loadEnv>} config
 * @param {{ max: number, janela: string, nameSpace: string, rotulo: string }} limite
 */
async function registrarLimitePorIp(escopo, config, { max, janela, nameSpace, rotulo }) {
  const redis = config.REDIS_URL
    ? new Redis(config.REDIS_URL, {
        enableOfflineQueue: false,
        connectTimeout: REDIS_TIMEOUT_MS,
        maxRetriesPerRequest: 1,
      })
    : null;

  // Sem listener, erro de conexão do ioredis derruba o processo.
  redis?.on('error', (erro) => escopo.log.warn({ err: erro }, rotulo));

  if (redis) {
    escopo.addHook('onClose', async () => redis.disconnect());
  }

  await escopo.register(rateLimit, {
    global: true,
    max,
    timeWindow: janela,
    nameSpace,
    ...(redis ? { redis } : {}),
    skipOnError: true,
    errorResponseBuilder: (_request, contexto) =>
      new AppError({
        statusCode: HTTP_STATUS.TOO_MANY_REQUESTS,
        code: ERROR_CODES.RATE_LIMITED,
        message: `Muitas tentativas. Tente de novo em ${contexto.after}.`,
      }),
  });
}

/**
 * Rotas chamadas por serviço de fora (`registerWebhooks`), cada módulo sob
 * `/webhooks/<key>` (ex.: `/webhooks/atendimento/whatsapp`). Escopo próprio,
 * sem `authenticateHook` nem `exigirModuloAtivo`: quem chama se prova pela
 * assinatura e o tenant só é conhecido no processamento.
 *
 * O corpo `application/json` chega cru (Buffer, até 1 MB): a assinatura é
 * sobre os bytes exatos, e o módulo faz o `JSON.parse` depois de conferir. O
 * parser só vale neste escopo; outro tipo de corpo recebe 415.
 *
 * @param {import('fastify').FastifyInstance} app
 * @param {import('#core/types/module.js').Module[]} modules
 * @param {ReturnType<typeof loadEnv>} config
 */
async function registrarWebhooks(app, modules, config) {
  const comWebhooks = modules.filter((module) => module.registerWebhooks);

  if (comWebhooks.length === 0) {
    return;
  }

  await app.register(
    async (webhooks) => {
      webhooks.removeAllContentTypeParsers();

      webhooks.addContentTypeParser(
        'application/json',
        { parseAs: 'buffer', bodyLimit: LIMITE_WEBHOOKS.CORPO_BYTES },
        (_request, corpo, pronto) => pronto(null, corpo),
      );

      await registrarLimitePorIp(webhooks, config, {
        max: LIMITE_WEBHOOKS.POR_IP,
        janela: LIMITE_WEBHOOKS.JANELA,
        nameSpace: 'limite-webhooks-',
        rotulo: 'Limite de webhooks sem Redis',
      });

      webhooks.addHook('onSend', async (_request, reply) => {
        reply.header('Cache-Control', 'no-store');
        reply.header('X-Robots-Tag', 'noindex, nofollow');
      });

      for (const module of comWebhooks) {
        const registrar = /** @type {NonNullable<typeof module.registerWebhooks>} */ (
          module.registerWebhooks
        );

        await webhooks.register(async (escopo) => registrar(escopo), {
          prefix: `/${module.key}`,
        });
      }
    },
    { prefix: PREFIXO_WEBHOOKS },
  );
}

/**
 * O caminho de uma rota pública carrega segredo (o token do link): o log
 * guarda só `/public/<recurso>` e troca o resto por `[oculto]`. Em
 * `/webhooks`, o segredo vem na query string (`hub.verify_token` da
 * verificação da Meta): o log guarda só o caminho.
 *
 * @param {string} url
 * @returns {string}
 */
export function urlParaLog(url) {
  const [caminho] = url.split('?');

  if (caminho === PREFIXO_WEBHOOKS || caminho.startsWith(`${PREFIXO_WEBHOOKS}/`)) {
    return caminho;
  }

  if (!caminho.startsWith(`${PREFIXO_PUBLICO}/`)) {
    return url;
  }

  const [, , recurso, ...resto] = caminho.split('/');

  return resto.length > 0 ? `${PREFIXO_PUBLICO}/${recurso}/[oculto]` : caminho;
}

/**
 * Liga o serializador de requisição que não grava segredo da URL.
 *
 * @param {boolean | object} logger
 * @returns {boolean | object}
 */
function comUrlSegura(logger) {
  if (!logger) {
    return logger;
  }

  const base = logger === true ? {} : /** @type {object} */ (logger);

  return {
    ...base,
    serializers: {
      .../** @type {{ serializers?: object }} */ (base).serializers,
      req: (request) => ({
        method: request.method,
        url: urlParaLog(request.url),
        host: request.host,
        remoteAddress: request.ip,
      }),
    },
  };
}

/** @param {import('#core/types/module.js').Module[]} modules */
function assertUniqueModuleKeys(modules) {
  const keys = new Set();

  for (const module of modules) {
    if (keys.has(module.key)) {
      throw new Error(`Módulo duplicado: "${module.key}".`);
    }

    keys.add(module.key);
  }
}
