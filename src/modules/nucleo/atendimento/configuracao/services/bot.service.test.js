/**
 * @file Testes unitários da regra da chave do bot (CFG-02), com o adapter mockado.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { HTTP_STATUS } from '#shared/constants/index.js';

import {
  buscarCanalDoTenant,
  gravarChaveDoCanal,
  gravarChaveGeral,
  lerChaveGeral,
  lerChavesDoBot,
  listarCanaisComChave,
} from '../adapters/bot.repository.js';
import { botEstaLigado, definirBotDoCanal, definirBotGeral } from './bot.service.js';

vi.mock('../adapters/bot.repository.js', () => ({
  buscarCanalDoTenant: vi.fn(),
  gravarChaveDoCanal: vi.fn(),
  gravarChaveGeral: vi.fn(),
  lerChaveGeral: vi.fn(),
  lerChavesDoBot: vi.fn(),
  listarCanaisComChave: vi.fn(),
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const CHAMADAS_ESPERADAS = 2;
const CANAL = '00000000-0000-4000-8000-0000000000c1';
const USUARIO = '00000000-0000-4000-8000-0000000000a1';

beforeEach(() => {
  vi.clearAllMocks();
  listarCanaisComChave.mockResolvedValue([]);
  lerChaveGeral.mockResolvedValue(true);
});

describe('botEstaLigado', () => {
  it.each([
    [true, true, true],
    [true, false, false],
    [false, true, false],
    [false, false, false],
  ])(
    'geral=%s, canal=%s → %s (vale só se as duas estiverem ligadas)',
    async (geral, canal, esperado) => {
      lerChavesDoBot.mockResolvedValue({ geral, canal });

      await expect(botEstaLigado(TENANT, CANAL)).resolves.toBe(esperado);
      expect(lerChavesDoBot).toHaveBeenCalledWith(TENANT, CANAL);
    },
  );

  it('desligar vale na hora: a leitura seguinte já vê a mudança, sem cache', async () => {
    lerChavesDoBot.mockResolvedValueOnce({ geral: true, canal: true });
    lerChavesDoBot.mockResolvedValueOnce({ geral: false, canal: true });

    expect(await botEstaLigado(TENANT, CANAL)).toBe(true);
    expect(await botEstaLigado(TENANT, CANAL)).toBe(false);
    expect(lerChavesDoBot).toHaveBeenCalledTimes(CHAMADAS_ESPERADAS);
  });
});

describe('definirBotGeral', () => {
  it('grava a chave com o autor e devolve a configuração atualizada', async () => {
    lerChaveGeral.mockResolvedValue(false);

    listarCanaisComChave.mockResolvedValue([
      { id: CANAL, nome: 'Vendas', estado: 'ativo', ligado: true },
    ]);

    const resposta = await definirBotGeral(TENANT, { ligado: false, usuarioId: USUARIO });

    expect(gravarChaveGeral).toHaveBeenCalledWith(TENANT, { ligado: false, usuarioId: USUARIO });

    expect(resposta).toEqual({
      ligado: false,
      canais: [{ id: CANAL, nome: 'Vendas', estado: 'ativo', ligado: true }],
    });
  });
});

describe('definirBotDoCanal', () => {
  it('canal do tenant: grava a chave do canal', async () => {
    buscarCanalDoTenant.mockResolvedValue({ id: CANAL, nome: 'Vendas', estado: 'ativo' });

    await definirBotDoCanal(TENANT, CANAL, { ligado: false, usuarioId: USUARIO });

    expect(gravarChaveDoCanal).toHaveBeenCalledWith(TENANT, CANAL, {
      ligado: false,
      usuarioId: USUARIO,
    });
  });

  it('canal inexistente ou de outro tenant: 404 e nada gravado', async () => {
    buscarCanalDoTenant.mockResolvedValue(null);

    await expect(
      definirBotDoCanal(TENANT, CANAL, { ligado: false, usuarioId: USUARIO }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND, message: 'Canal não encontrado' });

    expect(gravarChaveDoCanal).not.toHaveBeenCalled();
  });
});
