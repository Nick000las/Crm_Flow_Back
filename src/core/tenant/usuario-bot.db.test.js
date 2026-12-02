import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  authenticateWithPassword,
  identifyEmail,
} from '#core/auth/login/services/login.service.js';
import { getAdminClient } from '#core/db/tenantClient.js';
import { ROLES } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { buscarUsuarioBot, emailDoBot, garantirUsuarioBot, NOME_DO_BOT } from './usuario-bot.js';

/**
 * Usuário técnico do Assistente (C2) contra o Postgres de verdade: um só por
 * tenant, mesmo com chamadas em paralelo; desativado não volta; e o login
 * trata o e-mail dele como inexistente.
 *
 * GRAVA no banco de `DATABASE_URL` (tenant SMOKE, apagado no fim): só roda
 * com `CRM_DB_TESTS=1`. Exige a 0052.
 */
const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TAMANHO_SUFIXO = 8;
const CHAMADAS_EM_PARALELO = 5;
const TIMEOUT_MS = 60_000;

rodar('usuário técnico do Assistente no banco (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantId = randomUUID();
  const bots = () => prisma.usuario.findMany({ where: { tenantId, role: ROLES.BOT } });

  beforeAll(async () => {
    await prisma.tenant.create({
      data: {
        id: tenantId,
        nome: 'SMOKE usuario bot',
        subdomain: `smoke-bot-${tenantId.slice(0, TAMANHO_SUFIXO)}`,
      },
    });
  });

  afterAll(async () => {
    await prisma.tenant.deleteMany({ where: { id: tenantId } }); // cascade
  });

  it('tenant sem bot: `buscarUsuarioBot` devolve null', async () => {
    expect(await buscarUsuarioBot(tenantId)).toBeNull();
  });

  it('duas vezes e em paralelo: um usuário só, sempre o mesmo id', async () => {
    const primeiro = await garantirUsuarioBot(tenantId);
    const paralelos = await Promise.all(
      Array.from({ length: CHAMADAS_EM_PARALELO }, () => garantirUsuarioBot(tenantId)),
    );

    expect(new Set([primeiro, ...paralelos])).toEqual(new Set([primeiro]));
    expect(await buscarUsuarioBot(tenantId)).toBe(primeiro);

    const [bot] = await bots();

    expect(await bots()).toHaveLength(1);

    expect(bot).toMatchObject({
      id: primeiro,
      nome: NOME_DO_BOT,
      email: emailDoBot(tenantId),
      senhaHash: null,
      ativo: true,
    });
  });

  it('o banco recusa um segundo BOT no tenant', async () => {
    await expect(
      prisma.usuario.create({
        data: { tenantId, nome: 'Outro', email: `outro-${tenantId}@smoke.test`, role: ROLES.BOT },
      }),
    ).rejects.toThrow();
  });

  it('login: o e-mail do bot responde como convite não encontrado', async () => {
    const email = emailDoBot(tenantId);

    await expect(
      identifyEmail({ email, emailConfig: /** @type {any} */ ({}) }),
    ).rejects.toMatchObject({ code: ERROR_CODES.AUTH_INVITE_NOT_FOUND });

    await expect(
      identifyEmail({
        email: `ninguem-${tenantId}@smoke.test`,
        emailConfig: /** @type {any} */ ({}),
      }),
    ).rejects.toMatchObject({ code: ERROR_CODES.AUTH_INVITE_NOT_FOUND });

    await expect(
      authenticateWithPassword({ email, senha: 'qualquer', emailConfig: /** @type {any} */ ({}) }),
    ).rejects.toMatchObject({ code: ERROR_CODES.AUTH_INVALID_CREDENTIALS });
  });

  it('desativado não é reativado: devolve o mesmo id com `ativo = false`', async () => {
    const id = await garantirUsuarioBot(tenantId);

    await prisma.usuario.update({ where: { id }, data: { ativo: false } });
    expect(await garantirUsuarioBot(tenantId)).toBe(id);
    expect(await prisma.usuario.findUnique({ where: { id } })).toMatchObject({ ativo: false });
  });
});
