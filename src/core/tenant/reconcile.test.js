import { describe, expect, it, vi } from 'vitest';

import { registrarModulos } from '#core/registry/modules.js';

import { avisarFeaturesLigadas, avisarTenantCriado, reconciliarModulos } from './reconcile.js';

const crm = {
  key: 'crm',
  reconciliar: vi.fn(),
  aoCriarTenant: vi.fn(),
  aoLigarFeatures: vi.fn(),
};
const kanban = { key: 'kanban_universal', reconciliar: vi.fn() };

registrarModulos([crm, kanban, { key: 'agendamento' } /* sem reconciliar */]);

describe('reconciliarModulos', () => {
  it('chama só os módulos pedidos que têm reconciliar', async () => {
    crm.reconciliar.mockResolvedValue([]);

    const resultado = await reconciliarModulos('t-1', ['crm', 'agendamento']);

    expect(crm.reconciliar).toHaveBeenCalledWith('t-1');
    expect(kanban.reconciliar).not.toHaveBeenCalled();
    expect(resultado).toEqual([{ moduleKey: 'crm', ok: true }]);
  });

  it('nunca lança: falha de um módulo vira item com erro e os outros seguem', async () => {
    const aviso = vi.spyOn(console, 'warn').mockImplementation(() => {});

    crm.reconciliar.mockRejectedValue(new Error('banco fora'));
    kanban.reconciliar.mockResolvedValue([]);

    const resultado = await reconciliarModulos('t-1', ['crm', 'kanban_universal']);

    expect(resultado).toEqual([
      { moduleKey: 'crm', ok: false, erro: 'banco fora' },
      { moduleKey: 'kanban_universal', ok: true },
    ]);

    expect(aviso).toHaveBeenCalled();
    aviso.mockRestore();
  });
});

describe('avisarFeaturesLigadas', () => {
  it('entrega a cada módulo só as flags dele', async () => {
    crm.aoLigarFeatures.mockResolvedValue(undefined);

    const resultado = await avisarFeaturesLigadas('t-1', ['crm.forecast', 'agendamento.x']);

    expect(crm.aoLigarFeatures).toHaveBeenCalledWith('t-1', ['crm.forecast']);
    expect(resultado).toEqual([{ moduleKey: 'crm', ok: true }]);
  });

  it('sem flag nova, não chama ninguém', async () => {
    crm.aoLigarFeatures.mockClear();
    await expect(avisarFeaturesLigadas('t-1', [])).resolves.toEqual([]);
    expect(crm.aoLigarFeatures).not.toHaveBeenCalled();
  });

  it('nunca lança: a falha vira item com erro', async () => {
    const aviso = vi.spyOn(console, 'warn').mockImplementation(() => {});

    crm.aoLigarFeatures.mockRejectedValue(new Error('banco fora'));

    const resultado = await avisarFeaturesLigadas('t-1', ['crm.forecast']);

    expect(resultado).toEqual([{ moduleKey: 'crm', ok: false, erro: 'banco fora' }]);
    expect(aviso).toHaveBeenCalled();
    aviso.mockRestore();
  });
});

describe('avisarTenantCriado', () => {
  it('chama só quem tem o gancho', async () => {
    crm.aoCriarTenant.mockResolvedValue(undefined);

    await expect(avisarTenantCriado('t-1')).resolves.toEqual([{ moduleKey: 'crm', ok: true }]);
    expect(crm.aoCriarTenant).toHaveBeenCalledWith('t-1');
  });

  it('reconciliar uma empresa existente não dispara o gancho', async () => {
    crm.aoCriarTenant.mockClear();
    crm.reconciliar.mockResolvedValue([]);
    await reconciliarModulos('t-1', ['crm']);
    expect(crm.aoCriarTenant).not.toHaveBeenCalled();
  });

  it('nunca lança: a falha vira item com erro', async () => {
    const aviso = vi.spyOn(console, 'warn').mockImplementation(() => {});

    crm.aoCriarTenant.mockRejectedValue(new Error('banco fora'));

    await expect(avisarTenantCriado('t-1')).resolves.toEqual([
      { moduleKey: 'crm', ok: false, erro: 'banco fora' },
    ]);

    expect(aviso).toHaveBeenCalled();
    aviso.mockRestore();
  });
});
