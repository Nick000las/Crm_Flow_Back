/* eslint-disable no-magic-numbers -- dias e instantes de fixture */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { encerrarCache } from '#core/cache/cache.js';
import { HTTP_STATUS, ROLES, TENANT_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  exigirAcessoDoUsuario,
  invalidarStatusDoTenant,
  recusarJanelaDeExportacao,
  STATUS_BLOQUEADOS,
  tenantBloqueado,
  tenantLiberado,
} from './status-acesso.js';

const findUnique = vi.fn();

vi.mock('#core/db/tenantClient.js', () => ({
  getAdminClient: vi.fn(() => ({ tenant: { findUnique } })),
}));

const TENANT = '00000000-0000-0000-0000-00000000000a';

beforeEach(async () => {
  findUnique.mockReset();
  await encerrarCache();
});

/**
 * Decisão do dono (10/12, M1): suspenso e cancelado bloqueiam tudo; trial,
 * active e past_due têm acesso normal.
 */
describe('tenantBloqueado', () => {
  it.each([TENANT_STATUS.SUSPENSO, TENANT_STATUS.CANCELADO])('%s bloqueia', (status) => {
    expect(tenantBloqueado(status)).toBe(true);
  });

  it.each([TENANT_STATUS.TRIAL, TENANT_STATUS.ACTIVE, TENANT_STATUS.PAST_DUE])(
    '%s não bloqueia',
    (status) => {
      expect(tenantBloqueado(status)).toBe(false);
    },
  );

  it('a lista de bloqueados é exatamente suspenso e cancelado', () => {
    expect([...STATUS_BLOQUEADOS].sort()).toEqual(
      [TENANT_STATUS.CANCELADO, TENANT_STATUS.SUSPENSO].sort(),
    );
  });
});

describe('exigirAcessoDoUsuario (login, MFA e refresh)', () => {
  it('suspenso: 403 TENANT_SUSPENSO', () => {
    expect(() =>
      exigirAcessoDoUsuario({ role: ROLES.DONO, tenant: { status: TENANT_STATUS.SUSPENSO } }),
    ).toThrow(
      expect.objectContaining({
        statusCode: HTTP_STATUS.FORBIDDEN,
        code: ERROR_CODES.TENANT_SUSPENSO,
      }),
    );
  });

  it('cancelado: 403 TENANT_CANCELADO', () => {
    expect(() =>
      exigirAcessoDoUsuario({
        role: ROLES.OPERADOR,
        tenant: { status: TENANT_STATUS.CANCELADO },
      }),
    ).toThrow(
      expect.objectContaining({
        statusCode: HTTP_STATUS.FORBIDDEN,
        code: ERROR_CODES.TENANT_CANCELADO,
      }),
    );
  });

  it.each([TENANT_STATUS.TRIAL, TENANT_STATUS.ACTIVE, TENANT_STATUS.PAST_DUE])(
    '%s passa',
    (status) => {
      expect(() => exigirAcessoDoUsuario({ role: ROLES.DONO, tenant: { status } })).not.toThrow();
    },
  );

  it('MASTER passa mesmo com o tenant dele bloqueado (o painel não se tranca)', () => {
    for (const status of STATUS_BLOQUEADOS) {
      expect(() => exigirAcessoDoUsuario({ role: ROLES.MASTER, tenant: { status } })).not.toThrow();
    }
  });
});

/**
 * Decisão do dono (12/12, M5): por 30 dias depois do cancelamento, só o DONO
 * entra, e só para exportar. O acesso devolve a janela; o resto do sistema
 * recusa pela marcação da rota (rbac.js).
 */
describe('janela de exportação depois do cancelamento', () => {
  const AGORA = new Date('2026-12-12T12:00:00Z');
  const DIA_MS = 86_400_000;
  const canceladoHa = (dias) => ({
    status: TENANT_STATUS.CANCELADO,
    canceladoEm: new Date(AGORA.getTime() - dias * DIA_MS),
  });

  it('DONO de tenant cancelado há menos de 30 dias passa, com o fim da janela', () => {
    const tenant = canceladoHa(5);

    expect(exigirAcessoDoUsuario({ role: ROLES.DONO, tenant }, AGORA)).toEqual({
      janelaExportacao: { ate: new Date(tenant.canceladoEm.getTime() + 30 * DIA_MS) },
    });
  });

  it('passou dos 30 dias: 403 TENANT_CANCELADO', () => {
    expect(() =>
      exigirAcessoDoUsuario({ role: ROLES.DONO, tenant: canceladoHa(30) }, AGORA),
    ).toThrow(expect.objectContaining({ code: ERROR_CODES.TENANT_CANCELADO }));
  });

  it('OPERADOR não tem janela', () => {
    expect(() =>
      exigirAcessoDoUsuario({ role: ROLES.OPERADOR, tenant: canceladoHa(1) }, AGORA),
    ).toThrow(expect.objectContaining({ code: ERROR_CODES.TENANT_CANCELADO }));
  });

  it('suspenso não tem janela, nem cancelado sem data', () => {
    expect(() =>
      exigirAcessoDoUsuario(
        { role: ROLES.DONO, tenant: { status: TENANT_STATUS.SUSPENSO, canceladoEm: AGORA } },
        AGORA,
      ),
    ).toThrow(expect.objectContaining({ code: ERROR_CODES.TENANT_SUSPENSO }));

    expect(() =>
      exigirAcessoDoUsuario(
        { role: ROLES.DONO, tenant: { status: TENANT_STATUS.CANCELADO, canceladoEm: null } },
        AGORA,
      ),
    ).toThrow(expect.objectContaining({ code: ERROR_CODES.TENANT_CANCELADO }));
  });

  it('o tempo real recusa o token da janela (o socket não passa pelo authenticateHook)', () => {
    expect(() => recusarJanelaDeExportacao({ janelaExportacao: { ate: 'x' } })).toThrow(
      expect.objectContaining({ code: ERROR_CODES.TENANT_CANCELADO }),
    );

    expect(() => recusarJanelaDeExportacao({ tenantId: TENANT, role: ROLES.DONO })).not.toThrow();
  });

  it('acesso normal não traz janela', () => {
    expect(
      exigirAcessoDoUsuario({ role: ROLES.DONO, tenant: { status: TENANT_STATUS.ACTIVE } }, AGORA),
    ).toBeNull();
  });
});

describe('tenantLiberado (webhook e bot)', () => {
  it('lê o status do banco e guarda em cache até a invalidação', async () => {
    findUnique.mockResolvedValue({ status: TENANT_STATUS.ACTIVE });

    await expect(tenantLiberado(TENANT)).resolves.toBe(true);
    await expect(tenantLiberado(TENANT)).resolves.toBe(true);
    expect(findUnique).toHaveBeenCalledTimes(1);

    findUnique.mockResolvedValue({ status: TENANT_STATUS.SUSPENSO });
    await invalidarStatusDoTenant(TENANT);

    await expect(tenantLiberado(TENANT)).resolves.toBe(false);
    expect(findUnique).toHaveBeenCalledTimes(['antes', 'depois da invalidação'].length);
  });

  it('tenant inexistente conta como bloqueado (nada roda para um tenant apagado)', async () => {
    findUnique.mockResolvedValue(null);

    await expect(tenantLiberado(TENANT)).resolves.toBe(false);
  });
});
