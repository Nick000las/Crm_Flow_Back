/**
 * @file Testes unitários da regra da chave do bot (CFG-02), com o adapter e a trava de ligar
 * mockados: ligar passa pela trava (e não grava se ela recusa); desligar nunca passa.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AppError } from '#core/errors/app-error.js';
import { exigirBotLigavel } from '#modules/nucleo/atendimento/testes-do-bot/services/conferencia.service.js';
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

vi.mock('#modules/nucleo/atendimento/testes-do-bot/services/conferencia.service.js', () => ({
  exigirBotLigavel: vi.fn(),
}));

/** O 409 que a trava lança (o formato real é testado em conferencia.service). */
const recusaDaTrava = () =>
  new AppError({
    statusCode: HTTP_STATUS.CONFLICT,
    code: 'RESOURCE_CONFLICT',
    message: 'O bot não pode ser ligado',
    details: { codigo: 'BOT_NAO_PODE_LIGAR' },
  });

const TENANT = '00000000-0000-4000-8000-000000000001';
const CHAMADAS_ESPERADAS = 2;
const CANAL = '00000000-0000-4000-8000-0000000000c1';
const USUARIO = '00000000-0000-4000-8000-0000000000a1';

beforeEach(() => {
  vi.clearAllMocks();
  listarCanaisComChave.mockResolvedValue([]);
  lerChaveGeral.mockResolvedValue(true);
  exigirBotLigavel.mockResolvedValue(undefined);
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

    expect(exigirBotLigavel).not.toHaveBeenCalled();
  });

  it('ligar confere a trava antes de gravar', async () => {
    await definirBotGeral(TENANT, { ligado: true, usuarioId: USUARIO });

    expect(exigirBotLigavel).toHaveBeenCalledWith(TENANT);
    expect(gravarChaveGeral).toHaveBeenCalledWith(TENANT, { ligado: true, usuarioId: USUARIO });
  });

  it('trava recusa: 409 e nada gravado', async () => {
    exigirBotLigavel.mockRejectedValue(recusaDaTrava());

    await expect(
      definirBotGeral(TENANT, { ligado: true, usuarioId: USUARIO }),
    ).rejects.toMatchObject({
      statusCode: HTTP_STATUS.CONFLICT,
      details: { codigo: 'BOT_NAO_PODE_LIGAR' },
    });

    expect(gravarChaveGeral).not.toHaveBeenCalled();
  });

  it('desligar passa mesmo com a trava recusando (nem a consulta)', async () => {
    exigirBotLigavel.mockRejectedValue(recusaDaTrava());

    await definirBotGeral(TENANT, { ligado: false, usuarioId: USUARIO });

    expect(exigirBotLigavel).not.toHaveBeenCalled();
    expect(gravarChaveGeral).toHaveBeenCalled();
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
    expect(exigirBotLigavel).not.toHaveBeenCalled();
  });

  it('ligar o canal com a trava recusando: 409 e nada gravado', async () => {
    buscarCanalDoTenant.mockResolvedValue({ id: CANAL, nome: 'Vendas', estado: 'ativo' });
    exigirBotLigavel.mockRejectedValue(recusaDaTrava());

    await expect(
      definirBotDoCanal(TENANT, CANAL, { ligado: true, usuarioId: USUARIO }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.CONFLICT });

    expect(exigirBotLigavel).toHaveBeenCalledWith(TENANT);
    expect(gravarChaveDoCanal).not.toHaveBeenCalled();
  });

  it('desligar o canal não passa pela trava', async () => {
    buscarCanalDoTenant.mockResolvedValue({ id: CANAL, nome: 'Vendas', estado: 'ativo' });
    exigirBotLigavel.mockRejectedValue(recusaDaTrava());

    await definirBotDoCanal(TENANT, CANAL, { ligado: false, usuarioId: USUARIO });

    expect(exigirBotLigavel).not.toHaveBeenCalled();
    expect(gravarChaveDoCanal).toHaveBeenCalled();
  });
});
