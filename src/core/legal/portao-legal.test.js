import { randomUUID } from 'node:crypto';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getAdminClient } from '#core/db/tenantClient.js';
import { DOCUMENTO_LEGAL, HTTP_STATUS, ROLES } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { avaliarPendencias, exigirAceitesLegais, pendenciasLegais } from './portao-legal.js';

// O setup dos testes troca este módulo por um portão aberto (tooling/vitest/setup.js);
// aqui é o real.
vi.unmock('#core/legal/portao-legal.js');

vi.mock('#core/db/tenantClient.js', () => ({
  getAdminClient: vi.fn(),
  getTenantClient: vi.fn(),
  disconnectDatabase: vi.fn(),
}));

const VIGENTE_DESDE = '2026-12-01T03:00:00.000Z';
// Uma consulta para os contratos do tenant e uma para a privacidade do usuário.
const CONSULTAS_POR_LEITURA = 2;

/** @param {string} tipo */
const documento = (tipo) => ({
  documentoId: randomUUID(),
  tipo,
  versao: 1,
  vigenteDesde: VIGENTE_DESDE,
});

const TERMOS = documento(DOCUMENTO_LEGAL.TERMOS_USO);
const PRIVACIDADE = documento(DOCUMENTO_LEGAL.PRIVACIDADE);

/**
 * Decisões do dono (11/12): o DONO aceita os contratos (termos, DPA com os
 * subprocessadores, termos de IA) pelo tenant, e cada usuário aceita a
 * privacidade por si. O OPERADOR fica bloqueado até o DONO aceitar.
 */
describe('avaliarPendencias', () => {
  it('DONO: contratos e a própria privacidade, todos aceitáveis por ele', () => {
    expect(
      avaliarPendencias({ role: ROLES.DONO, contratos: [TERMOS], privacidade: [PRIVACIDADE] }),
    ).toEqual({
      pendentes: [
        { ...TERMOS, quemAceita: 'dono', podeAceitar: true },
        { ...PRIVACIDADE, quemAceita: 'usuario', podeAceitar: true },
      ],
      aguardandoDono: false,
    });
  });

  it('OPERADOR com contrato pendente: aguarda o DONO e não aceita o contrato', () => {
    expect(
      avaliarPendencias({ role: ROLES.OPERADOR, contratos: [TERMOS], privacidade: [] }),
    ).toEqual({
      pendentes: [{ ...TERMOS, quemAceita: 'dono', podeAceitar: false }],
      aguardandoDono: true,
    });
  });

  it('OPERADOR só com a privacidade pendente: aceita ele mesmo', () => {
    expect(
      avaliarPendencias({ role: ROLES.OPERADOR, contratos: [], privacidade: [PRIVACIDADE] }),
    ).toEqual({
      pendentes: [{ ...PRIVACIDADE, quemAceita: 'usuario', podeAceitar: true }],
      aguardandoDono: false,
    });
  });

  it('nada pendente', () => {
    expect(avaliarPendencias({ role: ROLES.DONO, contratos: [], privacidade: [] })).toEqual({
      pendentes: [],
      aguardandoDono: false,
    });
  });
});

describe('portão', () => {
  const queryRaw = vi.fn();

  beforeEach(() => {
    queryRaw.mockReset();
    getAdminClient.mockReturnValue({ $queryRaw: queryRaw });
  });

  /** Cada teste com o seu tenant e usuário: o cache em memória não vaza entre eles. */
  const contexto = (role) => ({ tenantId: randomUUID(), userId: randomUUID(), role });

  it('MASTER é isento e nem consulta o banco', async () => {
    const master = { tenantId: null, userId: randomUUID(), role: ROLES.MASTER };

    await expect(exigirAceitesLegais(master)).resolves.toBeUndefined();

    await expect(pendenciasLegais(master)).resolves.toEqual({
      pendentes: [],
      aguardandoDono: false,
    });

    expect(queryRaw).not.toHaveBeenCalled();
  });

  it('sem pendência, passa', async () => {
    queryRaw.mockResolvedValue([]);

    await expect(exigirAceitesLegais(contexto(ROLES.DONO))).resolves.toBeUndefined();
  });

  it('com pendência: 403 ACEITE_LEGAL_PENDENTE com a lista e quem precisa aceitar', async () => {
    queryRaw.mockResolvedValueOnce([TERMOS]).mockResolvedValueOnce([]);

    const erro = await exigirAceitesLegais(contexto(ROLES.OPERADOR)).catch((e) => e);

    expect(erro).toMatchObject({
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: ERROR_CODES.ACEITE_LEGAL_PENDENTE,
      details: {
        pendentes: [{ ...TERMOS, quemAceita: 'dono', podeAceitar: false }],
        aguardandoDono: true,
      },
    });
  });

  it('a segunda leitura do mesmo usuário vem do cache', async () => {
    queryRaw.mockResolvedValue([]);

    const dono = contexto(ROLES.DONO);

    await exigirAceitesLegais(dono);
    await exigirAceitesLegais(dono);

    expect(queryRaw).toHaveBeenCalledTimes(CONSULTAS_POR_LEITURA);
  });
});
