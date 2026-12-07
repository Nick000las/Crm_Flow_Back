/**
 * @file Testes do helper de aviso (C12): repassa tipo e ids ao `avisarConversa` e nunca deixa a
 * falha dele chegar a quem gravou.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TIPOS_DE_AVISO } from '../inbox/constants.js';
import { avisarSemFalhar } from './avisar-conversa.service.js';

const mocks = vi.hoisted(() => ({ avisarConversa: vi.fn() }));

vi.mock('../inbox/tempo-real.publico.js', async (importOriginal) => ({
  ...(await importOriginal()),
  avisarConversa: mocks.avisarConversa,
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const CONVERSA = '00000000-0000-4000-8000-0000000000c2';
const MENSAGEM = '00000000-0000-4000-8000-0000000000a1';

beforeEach(() => {
  mocks.avisarConversa.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('avisarSemFalhar', () => {
  it('repassa tenant, conversa, tipo e extras ao avisarConversa', async () => {
    await avisarSemFalhar(TENANT, CONVERSA, TIPOS_DE_AVISO.MENSAGEM, { mensagemId: MENSAGEM });

    expect(mocks.avisarConversa).toHaveBeenCalledWith(TENANT, CONVERSA, 'mensagem', {
      mensagemId: MENSAGEM,
    });
  });

  it('falha do avisarConversa vira log só com ids e não lança', async () => {
    const erro = vi.spyOn(console, 'error').mockImplementation(() => {});

    mocks.avisarConversa.mockRejectedValue(new Error('redis fora, texto da mensagem'));

    await expect(
      avisarSemFalhar(TENANT, CONVERSA, TIPOS_DE_AVISO.STATUS, { mensagemId: MENSAGEM }),
    ).resolves.toBeUndefined();

    const log = erro.mock.calls.flat().join(' ');

    expect(log).toContain(CONVERSA);
    expect(log).toContain(TENANT);
    expect(log).not.toContain('texto da mensagem');
  });
});
