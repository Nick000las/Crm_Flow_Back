import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { getAdminClient } from '#core/db/tenantClient.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { atualizarPreferencias, obterPreferencias } from './preferencias.service.js';

/**
 * Isolamento das preferências com PostgreSQL real (RLS do `app_tenant`). Só roda contra
 * banco local descartável — o CI usa `localhost`; o `.env` da aplicação (remoto) é
 * ignorado de propósito.
 */
const HOSTS_LOCAIS = ['localhost', '127.0.0.1'];

function bancoLocal(url) {
  try {
    return HOSTS_LOCAIS.includes(new URL(url).hostname);
  } catch {
    return false;
  }
}

const habilitado =
  bancoLocal(process.env.DATABASE_URL) && bancoLocal(process.env.TENANT_DATABASE_URL);

const prisma = getAdminClient();
const tenantA = randomUUID();
const tenantB = randomUUID();
const ana = randomUUID();
const bruno = randomUUID();
const outroTenant = randomUUID();
const inativo = randomUUID();
const PADRAO = { menu: { recolhido: false, gruposAbertos: [] } };

function usuario(id, tenantId, extra = {}) {
  return { id, tenantId, nome: id, email: `${id}@example.invalid`, senhaHash: 'x', ...extra };
}

async function salvoNoBanco(id) {
  const { preferencias } = await prisma.usuario.findUniqueOrThrow({
    where: { id },
    select: { preferencias: true },
  });

  return preferencias;
}

describe.skipIf(!habilitado)('preferências de interface com PostgreSQL e RLS', () => {
  beforeAll(async () => {
    await prisma.tenant.createMany({
      data: [
        { id: tenantA, nome: 'Pref A', subdomain: `pref-a-${tenantA}` },
        { id: tenantB, nome: 'Pref B', subdomain: `pref-b-${tenantB}` },
      ],
    });

    await prisma.usuario.createMany({
      data: [
        usuario(ana, tenantA),
        usuario(bruno, tenantA),
        usuario(outroTenant, tenantB),
        usuario(inativo, tenantA, { ativo: false }),
      ],
    });
  });

  beforeEach(async () => {
    await prisma.usuario.updateMany({
      where: { tenantId: { in: [tenantA, tenantB] } },
      data: { preferencias: {} },
    });
  });

  afterAll(async () => {
    await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
  });

  it('devolve os padrões para quem nunca salvou', async () => {
    await expect(obterPreferencias({ tenantId: tenantA, userId: ana })).resolves.toEqual(PADRAO);
  });

  it('grava só para o próprio usuário: colega e outro tenant seguem no padrão', async () => {
    await atualizarPreferencias({
      tenantId: tenantA,
      userId: ana,
      alteracoes: { menu: { recolhido: true, gruposAbertos: ['crm'] } },
    });

    await expect(obterPreferencias({ tenantId: tenantA, userId: ana })).resolves.toEqual({
      menu: { recolhido: true, gruposAbertos: ['crm'] },
    });

    await expect(obterPreferencias({ tenantId: tenantA, userId: bruno })).resolves.toEqual(PADRAO);

    await expect(obterPreferencias({ tenantId: tenantB, userId: outroTenant })).resolves.toEqual(
      PADRAO,
    );
  });

  it('mescla parcial: gravar um campo preserva o outro', async () => {
    await atualizarPreferencias({
      tenantId: tenantA,
      userId: ana,
      alteracoes: { menu: { gruposAbertos: ['crm', 'agenda'] } },
    });

    const resultado = await atualizarPreferencias({
      tenantId: tenantA,
      userId: ana,
      alteracoes: { menu: { recolhido: true } },
    });

    expect(resultado).toEqual({ menu: { recolhido: true, gruposAbertos: ['crm', 'agenda'] } });
    expect(await salvoNoBanco(ana)).toEqual(resultado);
  });

  it('gravações simultâneas de campos diferentes não se apagam', async () => {
    await Promise.all([
      atualizarPreferencias({
        tenantId: tenantA,
        userId: ana,
        alteracoes: { menu: { recolhido: true } },
      }),
      atualizarPreferencias({
        tenantId: tenantA,
        userId: ana,
        alteracoes: { menu: { gruposAbertos: ['atendimento'] } },
      }),
    ]);

    expect(await salvoNoBanco(ana)).toEqual({
      menu: { recolhido: true, gruposAbertos: ['atendimento'] },
    });
  });

  it('não lê preferências de usuário de outro tenant (RLS)', async () => {
    await prisma.usuario.update({
      where: { id: outroTenant },
      data: { preferencias: { menu: { recolhido: true } } },
    });

    await expect(
      obterPreferencias({ tenantId: tenantA, userId: outroTenant }),
    ).rejects.toMatchObject({ code: ERROR_CODES.AUTH_USER_INACTIVE });
  });

  it('não grava em usuário de outro tenant (RLS) e não altera o dado dele', async () => {
    await expect(
      atualizarPreferencias({
        tenantId: tenantB,
        userId: ana,
        alteracoes: { menu: { recolhido: true } },
      }),
    ).rejects.toMatchObject({ code: ERROR_CODES.AUTH_USER_INACTIVE });

    expect(await salvoNoBanco(ana)).toEqual({});
  });

  it('não grava para usuário inativo', async () => {
    await expect(
      atualizarPreferencias({
        tenantId: tenantA,
        userId: inativo,
        alteracoes: { menu: { recolhido: true } },
      }),
    ).rejects.toMatchObject({ code: ERROR_CODES.AUTH_USER_INACTIVE });

    expect(await salvoNoBanco(inativo)).toEqual({});
  });

  it('o banco recusa preferências que não são objeto', async () => {
    await expect(
      prisma.$executeRaw`
        UPDATE usuarios
        SET
          preferencias = '[]'::jsonb
        WHERE
          id = ${ana}::uuid
      `,
    ).rejects.toThrow(/usuarios_preferencias_objeto/);
  });
});
