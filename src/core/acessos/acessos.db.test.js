import { randomUUID } from 'node:crypto';

import bcrypt from 'bcryptjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '#api/app.js';
import { signAccessToken } from '#core/auth/jwt.js';
import { encerrarCache } from '#core/cache/cache.js';
import { encerrarContadores } from '#core/cache/contador-janela.js';
import { loadEnv } from '#core/config/env.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { invalidarStatusDoTenant } from '#core/tenant/status-acesso.js';
import { HTTP_STATUS, ROLES, TENANT_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { purgarAcessosAntigos } from './acessos.js';

/**
 * M4 da sprint de negócio contra o Postgres (decisões do dono em 11/12): o
 * log de acessos grava login, falha, bloqueio, refresh e logout com IP e
 * dispositivo, sem senha nem e-mail digitado; só o MASTER lê; a purga
 * apaga o que passou de 6 meses.
 *
 * GRAVA no banco de `DATABASE_URL`: tenants SMOKE, apagados no fim; as linhas
 * do log destes testes são apagadas pelo id dos usuários. Só roda com
 * `CRM_DB_TESTS=1`. Exige a migration 0111.
 */

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const SENHA = 'senha-de-teste-123';
const HASH_ROUNDS = 4;
const DISPOSITIVO = 'Mozilla/5.0 (teste M4)';

rodar('M4: log de acessos no banco', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantsCriados = [];
  const usuariosCriados = [];
  let app;
  let master;

  /** @param {string} rotulo @param {string} [status] */
  async function criarTenant(rotulo, status = TENANT_STATUS.ACTIVE) {
    const id = randomUUID();

    tenantsCriados.push(id);

    await prisma.tenant.create({
      data: {
        id,
        nome: `SMOKE m4 acessos ${rotulo}`,
        subdomain: `smoke-m4a-${id.slice(0, TAMANHO_SUFIXO)}`,
        status,
      },
    });

    await invalidarStatusDoTenant(id);

    return id;
  }

  /** @param {string} tenantId @param {string} role */
  async function criarUsuario(tenantId, role) {
    const email = `${role.toLowerCase()}-${randomUUID()}@smoke.invalid`;
    const usuario = await prisma.usuario.create({
      data: {
        tenantId,
        nome: `Usuário ${role}`,
        email,
        role,
        senhaHash: await bcrypt.hash(SENHA, HASH_ROUNDS),
      },
    });

    usuariosCriados.push(usuario.id);

    return { tenantId, userId: usuario.id, role, email };
  }

  /** @param {string} email @param {string} [senha] */
  const login = (email, senha = SENHA) =>
    app.inject({
      method: 'POST',
      url: '/auth/login/password',
      headers: { 'user-agent': DISPOSITIVO },
      payload: { email, senha },
    });

  /** @param {string} usuarioId */
  const acessosDe = (usuarioId) =>
    prisma.$queryRaw`
      SELECT evento, escopo, motivo, ip, dispositivo, alvo_tenant_id::text
      FROM public.log_acessos WHERE usuario_id = ${usuarioId}::uuid ORDER BY criado_em
    `;

  const autorizacao = ({ tenantId, userId, role }) => ({
    authorization: `Bearer ${signAccessToken(app, { tenantId, userId, role })}`,
  });

  beforeAll(async () => {
    app = await buildApp({ config: loadEnv() });
    master = await criarUsuario(await criarTenant('plataforma'), ROLES.MASTER);
  });

  afterAll(async () => {
    await prisma.$executeRaw`
      DELETE FROM public.log_acessos WHERE usuario_id = ANY(${usuariosCriados}::uuid[])
    `;

    await prisma.tenant.deleteMany({ where: { id: { in: tenantsCriados } } });
    await app?.close();
    await encerrarCache();
    await encerrarContadores();
  });

  it('login com sucesso grava evento, tenant, IP e dispositivo', async () => {
    const dono = await criarUsuario(await criarTenant('sucesso'), ROLES.DONO);

    expect((await login(dono.email)).statusCode).toBe(HTTP_STATUS.OK);

    expect(await acessosDe(dono.userId)).toEqual([
      {
        evento: 'login_sucesso',
        escopo: 'tenant',
        motivo: null,
        ip: expect.any(String),
        dispositivo: DISPOSITIVO,
        alvo_tenant_id: dono.tenantId,
      },
    ]);
  });

  it('senha errada grava a falha do usuário, sem a senha', async () => {
    const dono = await criarUsuario(await criarTenant('falha'), ROLES.DONO);

    expect((await login(dono.email, 'senha-errada')).statusCode).toBe(HTTP_STATUS.UNAUTHORIZED);

    const linhas = await acessosDe(dono.userId);

    expect(linhas).toEqual([
      expect.objectContaining({
        evento: 'login_falha',
        motivo: ERROR_CODES.AUTH_INVALID_CREDENTIALS,
        alvo_tenant_id: dono.tenantId,
      }),
    ]);

    expect(JSON.stringify(linhas)).not.toContain('senha-errada');
  });

  it('e-mail inexistente grava a falha sem usuário e sem guardar o e-mail digitado', async () => {
    const digitado = `ninguem-${randomUUID()}@smoke.invalid`;
    const antes = new Date();

    expect((await login(digitado)).statusCode).toBe(HTTP_STATUS.UNAUTHORIZED);

    const linhas = await prisma.$queryRaw`
      SELECT row_to_json(l)::text AS linha FROM public.log_acessos l
      WHERE criado_em >= ${antes} AND evento = 'login_falha' AND usuario_id IS NULL
    `;

    expect(linhas.length).toBeGreaterThan(0);
    expect(JSON.stringify(linhas)).not.toContain(digitado);
  });

  it('tenant suspenso grava o bloqueio com o motivo', async () => {
    const dono = await criarUsuario(
      await criarTenant('suspenso', TENANT_STATUS.SUSPENSO),
      ROLES.DONO,
    );

    expect((await login(dono.email)).statusCode).toBe(HTTP_STATUS.FORBIDDEN);

    expect(await acessosDe(dono.userId)).toEqual([
      expect.objectContaining({ evento: 'login_bloqueado', motivo: ERROR_CODES.TENANT_SUSPENSO }),
    ]);
  });

  it('refresh e logout entram no log', async () => {
    const dono = await criarUsuario(await criarTenant('refresh'), ROLES.DONO);
    const entrada = await login(dono.email);
    const cookie = entrada.cookies.find((item) => item.name === 'refresh_token');
    const { accessToken } = entrada.json().data;

    const refresh = await app.inject({
      method: 'POST',
      url: '/auth/refresh',
      cookies: { refresh_token: cookie.value },
      payload: {},
    });
    const saida = await app.inject({
      method: 'POST',
      url: '/auth/logout',
      headers: { authorization: `Bearer ${accessToken}` },
      payload: {},
    });

    expect(refresh.statusCode).toBe(HTTP_STATUS.OK);
    expect(saida.statusCode).toBe(HTTP_STATUS.OK);

    expect((await acessosDe(dono.userId)).map((linha) => linha.evento)).toEqual([
      'login_sucesso',
      'refresh',
      'logout',
    ]);
  });

  it('refresh com token inválido grava a falha', async () => {
    const antes = new Date();
    const resposta = await app.inject({
      method: 'POST',
      url: '/auth/refresh',
      cookies: { refresh_token: 'token-adulterado' },
      payload: {},
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.UNAUTHORIZED);

    const [{ n }] = await prisma.$queryRaw`
      SELECT count(*)::int AS n FROM public.log_acessos
      WHERE criado_em >= ${antes} AND evento = 'refresh_falha'
    `;

    expect(n).toBeGreaterThan(0);
  });

  it('só o MASTER lê: geral e por tenant; DONO 403; o app_tenant não tem privilégio', async () => {
    const dono = await criarUsuario(await criarTenant('leitura'), ROLES.DONO);

    await login(dono.email);

    const porTenant = await app.inject({
      method: 'GET',
      url: `/admin/tenants/${dono.tenantId}/acessos`,
      headers: autorizacao(master),
    });
    const geral = await app.inject({
      method: 'GET',
      url: `/admin/acessos?usuarioId=${dono.userId}&evento=login_sucesso`,
      headers: autorizacao(master),
    });
    const peloDono = await app.inject({
      method: 'GET',
      url: `/admin/tenants/${dono.tenantId}/acessos`,
      headers: autorizacao(dono),
    });

    expect(porTenant.statusCode).toBe(HTTP_STATUS.OK);

    expect(porTenant.json().data).toMatchObject({
      total: 1,
      itens: [{ evento: 'login_sucesso', usuarioId: dono.userId, dispositivo: DISPOSITIVO }],
    });

    expect(geral.json().data.total).toBe(1);
    expect(peloDono.statusCode).toBe(HTTP_STATUS.FORBIDDEN);

    await expect(
      getTenantClient(dono.tenantId, (tx) => tx.$queryRaw`SELECT 1 FROM public.log_acessos LIMIT 1`),
    ).rejects.toThrow(/permission denied/);
  });

  it('a purga apaga o que passou de 6 meses e mantém o resto', async () => {
    const dono = await criarUsuario(await criarTenant('purga'), ROLES.DONO);

    await prisma.$executeRaw`
      INSERT INTO public.log_acessos (usuario_id, evento, criado_em) VALUES
        (${dono.userId}::uuid, 'login_sucesso', now() - interval '6 months' - interval '1 day'),
        (${dono.userId}::uuid, 'refresh', now() - interval '6 months' + interval '1 day')
    `;

    expect(await purgarAcessosAntigos()).toBeGreaterThanOrEqual(1);
    expect((await acessosDe(dono.userId)).map((linha) => linha.evento)).toEqual(['refresh']);
  });
});
