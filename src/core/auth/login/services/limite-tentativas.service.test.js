/**
 * @file Testes do limite de tentativas do login (S0-01), com o contador simulado: nada em claro
 * na chave, bloqueio por e-mail+IP e por IP e o teto de e-mail não encontrado.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { LOGIN_RATE_LIMIT as L } from '#core/auth/constants.js';
import { incrementarContador, lerContador, zerarContador } from '#core/cache/contador-janela.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  exigirSenhaLiberada,
  registrarEmailNaoEncontrado,
  registrarFalhaDeSenha,
  zerarFalhasDeSenha,
} from './limite-tentativas.service.js';

vi.mock('#core/cache/contador-janela.js', () => ({
  incrementarContador: vi.fn(),
  lerContador: vi.fn(),
  zerarContador: vi.fn(),
}));

const ENTRADA = { email: 'pessoa@exemplo.com', ip: '203.0.113.9' };
const contagem = (total, restanteMs = 1500) => ({ total, restanteMs });

beforeEach(() => {
  vi.resetAllMocks();
});

describe('exigirSenhaLiberada', () => {
  it('abaixo dos tetos libera', async () => {
    lerContador.mockResolvedValue(contagem(0));

    await expect(exigirSenhaLiberada(ENTRADA)).resolves.toBeUndefined();
  });

  it.each([
    ['par e-mail + IP', L.MAX_PASSWORD_FAILURES_PER_EMAIL_IP, 0],
    ['IP', 0, L.MAX_PASSWORD_FAILURES_PER_IP],
  ])('teto do %s: 429 com Retry-After', async (_, porEmail, porIp) => {
    lerContador.mockResolvedValueOnce(contagem(porEmail)).mockResolvedValueOnce(contagem(porIp));

    await expect(exigirSenhaLiberada(ENTRADA)).rejects.toMatchObject({
      code: ERROR_CODES.RATE_LIMITED,
      headers: { 'Retry-After': '2' },
    });
  });
});

describe('contagem de falhas', () => {
  it('marca o momento em que o limite é atingido, sem e-mail nem IP na chave', async () => {
    incrementarContador
      .mockResolvedValueOnce(contagem(L.MAX_PASSWORD_FAILURES_PER_EMAIL_IP))
      .mockResolvedValueOnce(contagem(1));

    await expect(registrarFalhaDeSenha(ENTRADA)).resolves.toMatchObject({
      bloqueouEmailIp: true,
      bloqueouIp: false,
    });

    const chaves = incrementarContador.mock.calls.map(([chave]) => chave).join();

    expect(chaves).not.toContain(ENTRADA.email);
    expect(chaves).not.toContain(ENTRADA.ip);
  });

  it('acerto zera só o par e-mail + IP', async () => {
    await zerarFalhasDeSenha(ENTRADA);

    expect(zerarContador).toHaveBeenCalledTimes(1);
    expect(zerarContador.mock.calls[0][0]).toContain('senha:email-ip:');
  });

  it('e-mail não encontrado só vira erro depois do teto', async () => {
    incrementarContador.mockResolvedValueOnce(contagem(L.MAX_UNKNOWN_EMAILS_PER_IP));

    expect((await registrarEmailNaoEncontrado(ENTRADA)).erro).toBeNull();

    incrementarContador.mockResolvedValueOnce(contagem(L.MAX_UNKNOWN_EMAILS_PER_IP + 1));

    expect((await registrarEmailNaoEncontrado(ENTRADA)).erro).toMatchObject({
      code: ERROR_CODES.RATE_LIMITED,
    });
  });
});
