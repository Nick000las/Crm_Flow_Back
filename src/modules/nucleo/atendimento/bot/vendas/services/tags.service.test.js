import { beforeEach, describe, expect, it, vi } from 'vitest';

import { lerTagsDoBot } from './tags.service.js';

const mocks = vi.hoisted(() => ({
  obterApiPublica: vi.fn(),
  buscarUsuarioBot: vi.fn(),
  listarTagsDoBot: vi.fn(),
}));

vi.mock('#core/registry/modules.js', () => ({ obterApiPublica: mocks.obterApiPublica }));
vi.mock('#core/tenant/usuario-bot.js', () => ({ buscarUsuarioBot: mocks.buscarUsuarioBot }));

const TENANT = '00000000-0000-4000-8000-000000000001';
const BOT = '00000000-0000-4000-8000-0000000000b0';
const TAGS = [{ chave: 'vip', rotulo: 'VIP' }];

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  mocks.buscarUsuarioBot.mockResolvedValue(BOT);
  mocks.listarTagsDoBot.mockResolvedValue({ tags: TAGS });
  mocks.obterApiPublica.mockReturnValue({ listarTagsDoBot: mocks.listarTagsDoBot });
});

describe('lerTagsDoBot (S1-B09)', () => {
  it('pede ao CRM com o ator BOT e devolve as tags', async () => {
    expect(await lerTagsDoBot(TENANT)).toEqual(TAGS);

    expect(mocks.listarTagsDoBot).toHaveBeenCalledWith({
      tenantId: TENANT,
      usuarioId: BOT,
      papel: 'BOT',
      origem: 'bot',
    });
  });

  it('sem bot, sem a função no CRM, CRM fora do registro ou com erro: nenhuma', async () => {
    mocks.buscarUsuarioBot.mockResolvedValueOnce(null);
    expect(await lerTagsDoBot(TENANT)).toEqual([]);

    mocks.obterApiPublica.mockReturnValueOnce({});
    expect(await lerTagsDoBot(TENANT)).toEqual([]);

    mocks.obterApiPublica.mockImplementationOnce(() => {
      throw new Error('sem crm');
    });

    expect(await lerTagsDoBot(TENANT)).toEqual([]);

    mocks.listarTagsDoBot.mockRejectedValueOnce(
      Object.assign(new Error('x'), { code: 'FORBIDDEN' }),
    );

    expect(await lerTagsDoBot(TENANT)).toEqual([]);
    expect(vi.mocked(console.warn).mock.calls.at(-1)[0]).toContain('FORBIDDEN');
  });
});
