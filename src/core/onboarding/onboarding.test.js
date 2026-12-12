import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { obterApiPublica } from '#core/registry/modules.js';
import { listarModulosAtivos } from '#core/tenant/module-access.js';
import { ROLES } from '#shared/constants/index.js';

import { calcularOnboarding, resumoOnboarding, resumosDosTenants } from './onboarding.js';

vi.mock('#core/tenant/module-access.js', () => ({ listarModulosAtivos: vi.fn() }));
vi.mock('#core/registry/modules.js', () => ({ obterApiPublica: vi.fn() }));

// Sem banco: o sinal do core vem pendente e não há registro gravado.
vi.mock('#core/db/tenantClient.js', () => ({
  getTenantClient: vi.fn(async (_tenantId, fn) =>
    fn({ $queryRaw: vi.fn().mockResolvedValue([{ usuario_convidado: false }]) }),
  ),
}));

const SAUDAVEL = 'tenant-ok';
const QUEBRADO = 'tenant-quebrado';

const SINAIS_DO_CRM = {
  funil_configurado: true,
  campos_crm: false,
  formulario_publicado: false,
};
// Sem o atendimento sobram 35 pontos; o funil (15) vira 43.
const SCORE_SO_FUNIL = 43;

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  listarModulosAtivos.mockResolvedValue(['crm']);

  obterApiPublica.mockImplementation(() => ({
    sinaisDeOnboarding: vi.fn(async (tenantId) =>
      tenantId === QUEBRADO ? { funil_configurado: true } : SINAIS_DO_CRM,
    ),
  }));
});

afterEach(() => vi.restoreAllMocks());

// Revisão do M3: o guia é UX e não pode derrubar a sessão nem o painel.
describe('módulo que não calcula um item', () => {
  it('GET /onboarding (calcularOnboarding) propaga o erro, com a chave que faltou', async () => {
    await expect(calcularOnboarding(QUEBRADO)).rejects.toThrow(/campos_crm/);
  });

  it('o resumo do /auth/me vira null, e o erro é logado', async () => {
    await expect(resumoOnboarding({ tenantId: QUEBRADO, role: ROLES.DONO })).resolves.toBeNull();
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining(QUEBRADO));
  });

  it('no painel do MASTER só o tenant com problema vem null', async () => {
    const resumos = await resumosDosTenants([SAUDAVEL, QUEBRADO]);

    expect(resumos.get(SAUDAVEL)).toEqual({ score: SCORE_SO_FUNIL, conclusao: null });
    expect(resumos.get(QUEBRADO)).toBeNull();
  });
});
