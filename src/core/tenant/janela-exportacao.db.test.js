/* eslint-disable no-magic-numbers -- dias de fixture */
import { randomUUID } from 'node:crypto';

import bcrypt from 'bcryptjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '#api/app.js';
import { encerrarCache } from '#core/cache/cache.js';
import { encerrarContadores } from '#core/cache/contador-janela.js';
import { loadEnv } from '#core/config/env.js';
import { getAdminClient } from '#core/db/tenantClient.js';
import { invalidarStatusDoTenant } from '#core/tenant/status-acesso.js';
import { CRM_FEATURES, MODULO_CRM } from '#modules/nucleo/crm/constants.js';
import { reconciliarTenant } from '#modules/nucleo/crm/services/reconcile.service.js';
import { HTTP_STATUS, ROLES, TENANT_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

/**
 * M5 da sprint de negócio (decisão do dono em 12/12): por 30 dias depois do
 * cancelamento, só o DONO entra, e só para exportar (e ler as listas de que o
 * filtro precisa). Qualquer outra rota dá 403 TENANT_CANCELADO; o OPERADOR
 * não entra; depois dos 30 dias, ninguém entra; suspenso não tem janela.
 *
 * GRAVA no banco de `DATABASE_URL`: um tenant SMOKE, apagado no fim. Só roda
 * com `CRM_DB_TESTS=1`.
 */

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const SENHA = 'senha-de-teste-123';
const HASH_ROUNDS = 4;
const DIA_MS = 86_400_000;

rodar('M5: janela de exportação depois do cancelamento', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantId = randomUUID();
  let app;
  let donoEmail;
  let operadorEmail;

  /** @param {string} role */
  async function criarUsuario(role) {
    const email = `${role.toLowerCase()}-${randomUUID()}@smoke.invalid`;

    await prisma.usuario.create({
      data: {
        tenantId,
        nome: `Usuário ${role}`,
        email,
        role,
        senhaHash: await bcrypt.hash(SENHA, HASH_ROUNDS),
      },
    });

    return email;
  }

  /** @param {string} status @param {number | null} diasAtras */
  async function mudarStatus(status, diasAtras) {
    await prisma.tenant.update({
      where: { id: tenantId },
      data: {
        status,
        canceladoEm: diasAtras === null ? null : new Date(Date.now() - diasAtras * DIA_MS),
      },
    });

    await invalidarStatusDoTenant(tenantId);
  }

  /** @param {string} email */
  const login = (email) =>
    app.inject({
      method: 'POST',
      url: '/auth/login/password',
      payload: { email, senha: SENHA },
    });

  /** @param {string} token @param {string} method @param {string} url @param {unknown} [payload] */
  const chamar = (token, method, url, payload) =>
    app.inject({ method, url, payload, headers: { authorization: `Bearer ${token}` } });

  beforeAll(async () => {
    app = await buildApp({ config: loadEnv() });

    await prisma.tenant.create({
      data: {
        id: tenantId,
        nome: 'SMOKE m5 janela',
        subdomain: `smoke-m5j-${tenantId.slice(0, TAMANHO_SUFIXO)}`,
      },
    });

    await prisma.tenantModule.create({ data: { tenantId, moduleKey: MODULO_CRM } });

    await prisma.tenantModuleFeature.create({
      data: { tenantId, moduleKey: MODULO_CRM, featureKey: CRM_FEATURES.MASSA },
    });

    await reconciliarTenant(tenantId);

    donoEmail = await criarUsuario(ROLES.DONO);
    operadorEmail = await criarUsuario(ROLES.OPERADOR);
  });

  afterAll(async () => {
    await prisma.$executeRaw`DELETE FROM modulo_crm.leads WHERE tenant_id = ${tenantId}::uuid`;
    await prisma.tenant.deleteMany({ where: { id: tenantId } });
    await app?.close();
    await encerrarCache();
    await encerrarContadores();
  });

  it('cancelado há 5 dias: o DONO entra e só exporta; o resto dá 403; o OPERADOR não entra', async () => {
    await mudarStatus(TENANT_STATUS.CANCELADO, 5);

    const entrada = await login(donoEmail);

    expect(entrada.statusCode, entrada.body).toBe(HTTP_STATUS.OK);

    const token = entrada.json().data.accessToken;
    const eu = await chamar(token, 'GET', '/auth/me');

    expect(eu.statusCode, eu.body).toBe(HTTP_STATUS.OK);

    expect(new Date(eu.json().data.user.janelaExportacao.ate).getTime()).toBeGreaterThan(
      Date.now() + 24 * DIA_MS,
    );

    for (const [method, url, payload] of [
      ['POST', '/crm/export', { formato: 'csv', colunas: ['nome'] }],
      ['POST', '/crm/export/oportunidades', { formato: 'csv' }],
      ['GET', '/crm/export/colunas?tipo=oportunidades'],
      ['GET', '/crm/export/permissao'],
      ['GET', '/crm/configuracoes/pipelines'],
      ['GET', '/crm/leads/fields'],
      ['GET', '/crm/usuarios'],
      ['GET', '/crm/exportacoes'],
    ]) {
      const resposta = await chamar(token, method, url, payload);

      expect([url, resposta.statusCode]).toEqual([url, HTTP_STATUS.OK]);
    }

    for (const [method, url, payload] of [
      ['GET', '/crm/leads'],
      ['POST', '/crm/leads', { nome: 'Não pode', email: `${randomUUID()}@smoke.invalid` }],
      ['GET', '/crm/export/permissoes'],
      ['GET', '/onboarding'],
    ]) {
      const resposta = await chamar(token, method, url, payload);

      expect([url, resposta.statusCode]).toEqual([url, HTTP_STATUS.FORBIDDEN]);
      expect(resposta.json().error.code).toBe(ERROR_CODES.TENANT_CANCELADO);
    }

    const operador = await login(operadorEmail);

    expect(operador.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(operador.json().error.code).toBe(ERROR_CODES.TENANT_CANCELADO);
  });

  it('token da janela já vencida (ate no passado) não passa em rota nenhuma', async () => {
    const [{ id: donoId }] = await prisma.$queryRaw`
      SELECT id::text FROM usuarios WHERE email = ${donoEmail}
    `;
    const vencido = app.jwt.access.sign({
      tenantId,
      userId: donoId,
      role: ROLES.DONO,
      janelaExportacao: { ate: new Date(Date.now() - 1000).toISOString() },
    });
    const resposta = await chamar(vencido, 'GET', '/crm/export/permissao');

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(resposta.json().error.code).toBe(ERROR_CODES.TENANT_CANCELADO);
  });

  it('cancelado há mais de 30 dias: o DONO não entra', async () => {
    await mudarStatus(TENANT_STATUS.CANCELADO, 31);

    const entrada = await login(donoEmail);

    expect(entrada.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(entrada.json().error.code).toBe(ERROR_CODES.TENANT_CANCELADO);
  });

  it('suspenso não tem janela', async () => {
    await mudarStatus(TENANT_STATUS.SUSPENSO, null);

    const entrada = await login(donoEmail);

    expect(entrada.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(entrada.json().error.code).toBe(ERROR_CODES.TENANT_SUSPENSO);
  });

  it('reativado, o login volta a ser normal (sem janela)', async () => {
    await mudarStatus(TENANT_STATUS.ACTIVE, null);

    const token = (await login(donoEmail)).json().data.accessToken;
    const eu = await chamar(token, 'GET', '/auth/me');

    expect(eu.json().data.user.janelaExportacao).toBeUndefined();
    expect((await chamar(token, 'GET', '/crm/leads')).statusCode).toBe(HTTP_STATUS.OK);
  });
});
