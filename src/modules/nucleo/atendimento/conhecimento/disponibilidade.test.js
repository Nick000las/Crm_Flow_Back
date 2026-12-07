/* eslint-disable no-magic-numbers -- datas e horas de fixture */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { obterContextoDoNegocio } from './contexto.service.js';
import { haHumanoDisponivel } from './disponibilidade.js';

vi.mock('./contexto.service.js', () => ({ obterContextoDoNegocio: vi.fn() }));

const TENANT = '00000000-0000-4000-8000-000000000001';
const HORARIO = {
  fuso: 'America/Manaus',
  semana: [{ dia: 3, intervalos: [{ inicio: '08:00', fim: '12:00' }] }],
  feriados: [{ data: '2026-12-09', nome: 'X' }],
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe('haHumanoDisponivel({ tenantId, agora })', () => {
  it('sem horário no contexto (ou flag desligada): disponível, sem promessa', async () => {
    vi.mocked(obterContextoDoNegocio).mockResolvedValue({ horario: null });

    await expect(haHumanoDisponivel({ tenantId: TENANT })).resolves.toEqual({
      disponivel: true,
      proximaAbertura: null,
    });

    expect(obterContextoDoNegocio).toHaveBeenCalledWith(TENANT);
  });

  it('usa o fuso do contexto: quarta 2026-12-02 08:00 em Manaus (-4) = 12:00Z', async () => {
    vi.mocked(obterContextoDoNegocio).mockResolvedValue({ horario: HORARIO });

    expect(
      (await haHumanoDisponivel({ tenantId: TENANT, agora: new Date('2026-12-02T11:59:00Z') }))
        .disponivel,
    ).toBe(false);

    expect(
      (await haHumanoDisponivel({ tenantId: TENANT, agora: new Date('2026-12-02T12:00:00Z') }))
        .disponivel,
    ).toBe(true);
  });

  it('feriado do contexto fecha o dia e a próxima abertura pula para a semana seguinte', async () => {
    vi.mocked(obterContextoDoNegocio).mockResolvedValue({ horario: HORARIO });

    await expect(
      haHumanoDisponivel({ tenantId: TENANT, agora: new Date('2026-12-09T14:00:00Z') }),
    ).resolves.toEqual({ disponivel: false, proximaAbertura: '2026-12-16T12:00:00.000Z' });
  });
});
