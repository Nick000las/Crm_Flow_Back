/**
 * @file A intenção do cliente gravada na conversa (S1-C03): sem intenção fica a anterior, e a
 * falha nunca interrompe a rodada nem leva a intenção para o log.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { gravarIntencaoDaConversa } from '../adapters/intencao.repository.js';
import { registrarIntencao } from './intencao.service.js';

vi.mock('../adapters/intencao.repository.js');

const TENANT = '00000000-0000-4000-8000-000000000001';
let aviso;

beforeEach(() => {
  vi.resetAllMocks();
  aviso = vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('registrarIntencao', () => {
  it('grava a intenção na conversa do tenant', async () => {
    await registrarIntencao(TENANT, { conversaId: 'conversa', intencao: 'orcamento' });

    expect(gravarIntencaoDaConversa).toHaveBeenCalledWith(TENANT, {
      conversaId: 'conversa',
      intencao: 'orcamento',
    });
  });

  it.each([undefined, ''])('intenção %j: não grava', async (intencao) => {
    await registrarIntencao(TENANT, { conversaId: 'conversa', intencao });

    expect(gravarIntencaoDaConversa).not.toHaveBeenCalled();
  });

  it('erro no banco não é relançado e o log não leva a intenção', async () => {
    vi.mocked(gravarIntencaoDaConversa).mockRejectedValue(new Error('banco'));

    await expect(
      registrarIntencao(TENANT, { conversaId: 'conversa', intencao: 'reclamacao' }),
    ).resolves.toBeUndefined();

    expect(aviso).toHaveBeenCalledTimes(1);
    expect(aviso.mock.calls[0].join(' ')).not.toContain('reclamacao');
  });
});
