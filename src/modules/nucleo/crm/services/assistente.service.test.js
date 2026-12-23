import { beforeEach, describe, expect, it, vi } from 'vitest';

import { featureAtiva } from '#core/tenant/feature-flags.js';
import { garantirUsuarioBot } from '#core/tenant/usuario-bot.js';

import { ACOES_CRM, CRM_FEATURES } from '../constants.js';
import { salvarAcoesDoAssistente } from './acoes.service.js';
import {
  aoCriarTenantNoCrm,
  aoLigarFeaturesDoCrm,
  PASSOS_ASSISTENTE,
} from './assistente.service.js';
import { aoLigarForecast } from './forecast-flag.service.js';

vi.mock('#core/tenant/feature-flags.js', () => ({ featureAtiva: vi.fn() }));
vi.mock('#core/tenant/usuario-bot.js', () => ({ garantirUsuarioBot: vi.fn() }));
vi.mock('./acoes.service.js', () => ({ salvarAcoesDoAssistente: vi.fn() }));
vi.mock('./forecast-flag.service.js', () => ({ aoLigarForecast: vi.fn() }));

const TENANT = '00000000-0000-0000-0000-000000000001';
const BOT_ID = '00000000-0000-0000-0000-0000000000b0';

beforeEach(() => {
  vi.clearAllMocks();
  garantirUsuarioBot.mockResolvedValue(BOT_ID);
  aoLigarForecast.mockResolvedValue(undefined);
});

describe('aoCriarTenantNoCrm', () => {
  it('empresa nova: o bot nasce só com "Ler leads" liberada', async () => {
    await aoCriarTenantNoCrm(TENANT);

    expect(salvarAcoesDoAssistente).toHaveBeenCalledExactlyOnceWith(TENANT, {
      [ACOES_CRM.PESSOA_LER]: true,
    });
  });

  it('empresa existente não muda: nem reconciliar nem ligar a flag liberam ação', async () => {
    featureAtiva.mockResolvedValue(true);
    await PASSOS_ASSISTENTE[0].executar(TENANT);
    await aoLigarFeaturesDoCrm(TENANT, [CRM_FEATURES.ASSISTENTE]);
    expect(salvarAcoesDoAssistente).not.toHaveBeenCalled();
  });
});

describe('aoLigarFeaturesDoCrm', () => {
  it('ligar `crm.assistente` cria o bot; o forecast segue recebendo as chaves', async () => {
    await aoLigarFeaturesDoCrm(TENANT, [CRM_FEATURES.ASSISTENTE]);
    expect(garantirUsuarioBot).toHaveBeenCalledWith(TENANT);
    expect(aoLigarForecast).toHaveBeenCalledWith(TENANT, [CRM_FEATURES.ASSISTENTE]);
  });

  it('outra flag não cria bot', async () => {
    await aoLigarFeaturesDoCrm(TENANT, [CRM_FEATURES.FORECAST]);
    expect(garantirUsuarioBot).not.toHaveBeenCalled();
  });

  it('falha do forecast não impede o bot, e é relançada', async () => {
    aoLigarForecast.mockRejectedValue(new Error('forecast falhou'));

    await expect(
      aoLigarFeaturesDoCrm(TENANT, [CRM_FEATURES.FORECAST, CRM_FEATURES.ASSISTENTE]),
    ).rejects.toThrow('forecast falhou');

    expect(garantirUsuarioBot).toHaveBeenCalledWith(TENANT);
  });
});

describe('passo de reconciliação do bot', () => {
  const [passo] = PASSOS_ASSISTENTE;

  it('com a flag: garante o bot', async () => {
    featureAtiva.mockResolvedValue(true);
    await expect(passo.executar(TENANT)).resolves.toEqual({ botId: BOT_ID });
    expect(featureAtiva).toHaveBeenCalledWith(TENANT, CRM_FEATURES.ASSISTENTE);
  });

  it('sem a flag: tenant sem bot', async () => {
    featureAtiva.mockResolvedValue(false);
    await expect(passo.executar(TENANT)).resolves.toEqual({ botId: null });
    expect(garantirUsuarioBot).not.toHaveBeenCalled();
  });
});
