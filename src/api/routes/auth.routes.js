/**
 * @file Centraliza o transporte HTTP de auth routes, na área de aplicação, preservando os
 * contratos da API.
 */
import {
  activatePassword,
  disableMfa,
  enableMfa,
  getAuthenticatedUser,
  getCurrentSession,
  getUserSettings,
  loginWithPassword,
  logout,
  refreshAccessToken,
  resendMfaCode,
  restoreCurrentSession,
  verifyActivationCode,
  verifyMfaCode,
  verifyUserLoginEmail,
} from '#core/auth/login/controllers/login.controller.js';
import {
  forgotPassword,
  recoverPassword,
} from '#core/auth/login/controllers/password-recovery.controller.js';
import { authenticateHook } from '#core/auth/rbac.js';
import { ROTA_BLOQUEADA_NA_IMPERSONACAO, ROTA_DE_LEITURA } from '#core/impersonacao/constants.js';
import { ROTA_SEM_ACEITE_LEGAL } from '#core/legal/portao-legal.js';
import { ROTA_DA_JANELA_DE_EXPORTACAO } from '#core/tenant/status-acesso.js';

/**
 * @param {import('fastify').FastifyInstance} app
 */
export function registerAuthRoutes(app) {
  app.get('/auth/session', restoreCurrentSession);

  // Sessão e logout respondem com aceite legal pendente (M2): o front precisa
  // da sessão para mostrar a tela de aceite, e de sair.
  app.get(
    '/me',
    {
      config: ROTA_SEM_ACEITE_LEGAL,
      preHandler: async (request, reply) => {
        if (request.headers.authorization) {
          return authenticateHook(request, reply);
        }
      },
    },
    getCurrentSession,
  );

  app.post('/auth/login', verifyUserLoginEmail);

  app.post('/auth/login/password', loginWithPassword);

  app.post('/auth/password/forgot', forgotPassword);
  app.post('/auth/password/reset', recoverPassword);

  app.post('/auth/activation/verify', verifyActivationCode);

  app.post('/auth/activation/password', activatePassword);

  app.post('/auth/mfa/verify', verifyMfaCode);
  app.post('/auth/mfa/resend', resendMfaCode);

  app.post('/auth/refresh', refreshAccessToken);

  app.put(
    '/auth/mfa',
    { preHandler: authenticateHook, config: ROTA_BLOQUEADA_NA_IMPERSONACAO },
    enableMfa,
  );

  app.delete(
    '/auth/mfa',
    { preHandler: authenticateHook, config: ROTA_BLOQUEADA_NA_IMPERSONACAO },
    disableMfa,
  );

  app.get(
    '/auth/me',
    {
      preHandler: authenticateHook,
      config: { ...ROTA_SEM_ACEITE_LEGAL, ...ROTA_DA_JANELA_DE_EXPORTACAO },
    },
    getAuthenticatedUser,
  );

  app.get('/auth/settings', { preHandler: authenticateHook }, getUserSettings);

  // Sair não escreve nada (na sessão de suporte devolve `{}`): vale também no modo leitura.
  app.post(
    '/auth/logout',
    {
      preHandler: authenticateHook,
      config: { ...ROTA_SEM_ACEITE_LEGAL, ...ROTA_DE_LEITURA, ...ROTA_DA_JANELA_DE_EXPORTACAO },
    },
    logout,
  );
}
