/* eslint-disable no-magic-numbers -- valores literais nos casos */
/**
 * @file Testes do access token do Google (S2-B04), com repository, provedor e cifra simulados:
 * reaproveita o válido, renova o vencido e marca para reautorizar quando o Google recusa.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  atualizarAccessToken,
  marcarConexaoParaReautorizar,
} from '../adapters/google.repository.js';
import { ESTADOS_DA_CONEXAO, TIPOS_DE_ERRO_DO_GOOGLE } from '../constants.js';
import { ErroDoGoogle } from '../erro-do-google.js';
import { configuracaoDoGoogle, obterProvedorDoGoogle } from '../provedor.js';
import { comTokenDeAcesso, tokenDeAcesso } from './acesso.service.js';
import { precisaRecifrar } from './segredos.js';

vi.mock('../adapters/google.repository.js', () => ({
  atualizarAccessToken: vi.fn(),
  marcarConexaoParaReautorizar: vi.fn(),
}));

vi.mock('../provedor.js', () => ({
  configuracaoDoGoogle: vi.fn(),
  obterProvedorDoGoogle: vi.fn(),
}));

vi.mock('./segredos.js', () => ({
  cifrarToken: (token) => ({ cifrado: `c:${token}`, versao: 2 }),
  decifrarToken: (cifrado) => cifrado.slice(2),
  precisaRecifrar: vi.fn(),
}));

const AGORA = new Date('2030-01-01T12:00:00Z');
const renovar = vi.fn();
const conexao = (extra = {}) => ({
  id: 'cx',
  estado: ESTADOS_DA_CONEXAO.CONECTADA,
  access_token_cifrado: 'c:atual',
  refresh_token_cifrado: 'c:refresh',
  access_expira_em: new Date('2030-01-01T13:00:00Z'),
  chave_versao: 2,
  ...extra,
});
const recusado = () => new ErroDoGoogle(TIPOS_DE_ERRO_DO_GOOGLE.TOKEN_INVALIDO);

beforeEach(() => {
  vi.resetAllMocks();
  configuracaoDoGoogle.mockReturnValue({});
  obterProvedorDoGoogle.mockReturnValue({ renovar });
  renovar.mockResolvedValue({ accessToken: 'novo', expiraEmSegundos: 3600 });
});

describe('tokenDeAcesso', () => {
  it('reaproveita o token válido sem chamar o Google', async () => {
    await expect(tokenDeAcesso('t', conexao(), { agora: AGORA })).resolves.toBe('atual');
    expect(renovar).not.toHaveBeenCalled();
  });

  it('vencido: renova e grava o novo cifrado, com a validade', async () => {
    const vencida = conexao({ access_expira_em: AGORA });

    await expect(tokenDeAcesso('t', vencida, { agora: AGORA })).resolves.toBe('novo');

    expect(atualizarAccessToken).toHaveBeenCalledWith('t', 'cx', {
      accessCifrado: 'c:novo',
      accessExpiraEm: new Date('2030-01-01T13:00:00Z'),
      chaveVersao: 2,
      refreshCifrado: null,
    });
  });

  it('chave antiga: renova e recifra o refresh', async () => {
    precisaRecifrar.mockReturnValue(true);

    await tokenDeAcesso('t', conexao(), { agora: AGORA });

    expect(atualizarAccessToken.mock.calls[0][2].refreshCifrado).toBe('c:refresh');
  });

  it.each([
    ['Google não configurado', () => configuracaoDoGoogle.mockReturnValue(null), {}],
    ['conexão para reautorizar', () => {}, { estado: 'reautorizar' }],
  ])('%s: token inválido', async (_, preparar, extra) => {
    preparar();

    await expect(tokenDeAcesso('t', conexao(extra))).rejects.toBeInstanceOf(ErroDoGoogle);
    expect(renovar).not.toHaveBeenCalled();
  });

  it('refresh recusado: marca para reautorizar e sobe o erro', async () => {
    renovar.mockRejectedValue(recusado());

    await expect(tokenDeAcesso('t', conexao(), { forcarRenovacao: true })).rejects.toBeInstanceOf(
      ErroDoGoogle,
    );

    expect(marcarConexaoParaReautorizar).toHaveBeenCalledWith('t', 'cx', expect.any(Object));
  });
});

describe('comTokenDeAcesso', () => {
  it('401 no meio do caminho: renova uma vez e repete', async () => {
    const chamada = vi.fn().mockRejectedValueOnce(recusado()).mockResolvedValue('ok');

    await expect(comTokenDeAcesso('t', conexao(), chamada, { agora: AGORA })).resolves.toBe('ok');
    expect(chamada.mock.calls).toEqual([['atual'], ['novo']]);
    expect(marcarConexaoParaReautorizar).not.toHaveBeenCalled();
  });

  it('recusado de novo: reautorizar', async () => {
    const chamada = vi.fn().mockRejectedValue(recusado());

    await expect(comTokenDeAcesso('t', conexao(), chamada, { agora: AGORA })).rejects.toThrow();
    expect(marcarConexaoParaReautorizar).toHaveBeenCalledTimes(1);
  });

  it('outro erro sobe sem renovar', async () => {
    const chamada = vi.fn().mockRejectedValue(new Error('rede'));

    await expect(comTokenDeAcesso('t', conexao(), chamada, { agora: AGORA })).rejects.toThrow(
      'rede',
    );

    expect(renovar).not.toHaveBeenCalled();
  });
});
