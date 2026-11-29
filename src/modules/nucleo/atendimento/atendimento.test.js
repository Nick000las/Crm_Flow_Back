import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MODULES } from '#api/modules.js';
import { assertModule } from '#core/types/module.js';
import { atendimentoModule } from './index.js';
import {
  ATENDIMENTO_FEATURES,
  MODULO_ATENDIMENTO,
  PENDENCIAS_DO_ATENDIMENTO,
} from './constants.js';
import { reconciliarTenant } from './services/reconcile.service.js';

const mocks = vi.hoisted(() => ({
  moduloAtivo: vi.fn(),
  featureAtiva: vi.fn(),
  buscarUsuarioBot: vi.fn(),
}));

vi.mock('#core/tenant/module-access.js', () => ({ moduloAtivo: mocks.moduloAtivo }));
vi.mock('#core/tenant/feature-flags.js', () => ({ featureAtiva: mocks.featureAtiva }));
vi.mock('#core/tenant/usuario-bot.js', () => ({ buscarUsuarioBot: mocks.buscarUsuarioBot }));

const TENANT = '00000000-0000-4000-8000-000000000001';
const BOT_ID = '00000000-0000-4000-8000-0000000000b0';
const TRES_FLAGS = 3;

describe('módulo atendimento', () => {
  it('passa no assertModule', () => {
    expect(() => assertModule(atendimentoModule)).not.toThrow();
    expect(atendimentoModule.key).toBe(MODULO_ATENDIMENTO);
    expect(atendimentoModule.name).toBe('Atendimento');
  });

  it('está registrado em MODULES', () => {
    expect(MODULES).toContain(atendimentoModule);
  });

  it('declara as três flags, todas com o prefixo do módulo', () => {
    expect(atendimentoModule.featureFlags).toHaveLength(TRES_FLAGS);
    expect(atendimentoModule.featureFlags).toEqual(
      expect.arrayContaining(['atendimento.canal_whatsapp', 'atendimento.midia', 'atendimento.ia']),
    );
    expect(Object.values(ATENDIMENTO_FEATURES)).toEqual(atendimentoModule.featureFlags);
  });

  it('não cria o bot: sem aoLigarFeatures', () => {
    expect(atendimentoModule.aoLigarFeatures).toBeUndefined();
  });
});

describe('reconciliar do atendimento', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('sem nada do CRM, relata as três pendências e não falha', async () => {
    mocks.moduloAtivo.mockResolvedValue(false);
    mocks.featureAtiva.mockResolvedValue(false);
    mocks.buscarUsuarioBot.mockResolvedValue(null);

    const relatorio = await reconciliarTenant(TENANT);

    expect(relatorio).toEqual({
      crmAtivo: false,
      assistenteLigado: false,
      botExiste: false,
      pendencias: [
        PENDENCIAS_DO_ATENDIMENTO.CRM_INATIVO,
        PENDENCIAS_DO_ATENDIMENTO.ASSISTENTE_DESLIGADO,
        PENDENCIAS_DO_ATENDIMENTO.BOT_AUSENTE,
      ],
    });
    expect(mocks.moduloAtivo).toHaveBeenCalledWith(TENANT, 'crm');
    expect(mocks.featureAtiva).toHaveBeenCalledWith(TENANT, 'crm.assistente');
  });

  it('com CRM, flag e bot, não tem pendência', async () => {
    mocks.moduloAtivo.mockResolvedValue(true);
    mocks.featureAtiva.mockResolvedValue(true);
    mocks.buscarUsuarioBot.mockResolvedValue(BOT_ID);

    expect((await reconciliarTenant(TENANT)).pendencias).toEqual([]);
  });

  it('flag ligada sem o bot relata só o bot ausente', async () => {
    mocks.moduloAtivo.mockResolvedValue(true);
    mocks.featureAtiva.mockResolvedValue(true);
    mocks.buscarUsuarioBot.mockResolvedValue(null);

    expect((await reconciliarTenant(TENANT)).pendencias).toEqual([
      PENDENCIAS_DO_ATENDIMENTO.BOT_AUSENTE,
    ]);
  });

  it('o relatório não carrega o id do bot nem do tenant', async () => {
    mocks.moduloAtivo.mockResolvedValue(true);
    mocks.featureAtiva.mockResolvedValue(true);
    mocks.buscarUsuarioBot.mockResolvedValue(BOT_ID);

    const texto = JSON.stringify(await reconciliarTenant(TENANT));
    expect(texto).not.toContain(BOT_ID);
    expect(texto).not.toContain(TENANT);
  });
});
