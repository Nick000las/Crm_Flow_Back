import { Buffer } from 'node:buffer';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AppError } from '#core/errors/app-error.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  atualizarCanal,
  buscarCanal,
  inserirCanal,
} from '../adapters/canais-cadastro.repository.js';
import { cadastrarCanal, editarCanal } from './canais.service.js';
import { decifrarTokenDoCanal } from './canal-token.service.js';

/** Regras do cadastro de canais, com o adapter mockado. */

vi.mock('../adapters/canais-cadastro.repository.js', () => ({
  listarCanais: vi.fn(),
  buscarCanal: vi.fn(),
  inserirCanal: vi.fn(),
  atualizarCanal: vi.fn(),
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const CANAL = '00000000-0000-4000-8000-0000000000c1';
const TOKEN = 'EAAG-token-de-teste-com-mais-de-vinte';
const TAMANHO_DA_CHAVE = 32;
const BYTE_DA_CHAVE = 7;
const CHAVE_DE_TESTE = Buffer.alloc(TAMANHO_DA_CHAVE, BYTE_DA_CHAVE).toString('base64');
const DATA = new Date('2026-01-02T03:04:05.000Z');
const SQLSTATE_DUPLICADO = { code: 'P2010', meta: { code: '23505' } };

const canal = (extra = {}) => ({
  id: CANAL,
  tipo: 'whatsapp',
  nome: 'Vendas',
  numeroExibicao: null,
  phoneNumberId: '123456',
  wabaId: null,
  estado: 'inativo',
  tokenConfigurado: false,
  criadoEm: DATA,
  atualizadoEm: DATA,
  ...extra,
});

/** @param {Promise<unknown>} promessa */
const erroDe = (promessa) =>
  promessa.then(
    () => null,
    (erro) => erro,
  );

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('CANAL_TOKEN_KEY', CHAVE_DE_TESTE);
  inserirCanal.mockResolvedValue(canal());
  atualizarCanal.mockResolvedValue(canal());
});

describe('cadastrarCanal', () => {
  it('cifra o token e a resposta não o traz', async () => {
    inserirCanal.mockResolvedValue(canal({ tokenConfigurado: true }));

    const resposta = await cadastrarCanal(TENANT, {
      nome: 'Vendas',
      phoneNumberId: '123456',
      token: TOKEN,
    });
    const gravado = inserirCanal.mock.calls[0][1].tokenCifrado;

    expect(gravado).not.toContain(TOKEN);
    expect(decifrarTokenDoCanal(gravado)).toBe(TOKEN);
    expect(JSON.stringify(resposta)).not.toContain(gravado);
    expect(resposta).toMatchObject({ tokenConfigurado: true, criadoEm: DATA.toISOString() });
    expect(resposta).not.toHaveProperty('tokenCifrado');
  });

  it('o estado padrão é inativo', async () => {
    await cadastrarCanal(TENANT, { nome: 'Vendas', phoneNumberId: '123456' });
    expect(inserirCanal.mock.calls[0][1]).toMatchObject({ estado: 'inativo', tokenCifrado: null });
  });

  it('ativar sem token → 400 em fields.estado, sem gravar', async () => {
    const erro = await erroDe(
      cadastrarCanal(TENANT, { nome: 'Vendas', phoneNumberId: '123456', estado: 'ativo' }),
    );

    expect(erro.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(erro.fields).toHaveProperty('estado');
    expect(inserirCanal).not.toHaveBeenCalled();
  });

  it('sem CANAL_TOKEN_KEY e com token → 503', async () => {
    vi.stubEnv('CANAL_TOKEN_KEY', '');

    const erro = await erroDe(
      cadastrarCanal(TENANT, { nome: 'Vendas', phoneNumberId: '123456', token: TOKEN }),
    );

    expect(erro.statusCode).toBe(HTTP_STATUS.SERVICE_UNAVAILABLE);
    expect(inserirCanal).not.toHaveBeenCalled();
  });

  it('sem CANAL_TOKEN_KEY e sem token cadastra normalmente', async () => {
    vi.stubEnv('CANAL_TOKEN_KEY', '');
    await cadastrarCanal(TENANT, { nome: 'Vendas', phoneNumberId: '123456' });
    expect(inserirCanal).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['P2010 com o SQLSTATE em meta', SQLSTATE_DUPLICADO],
    ['P2002', { code: 'P2002' }],
    ['só na mensagem', new Error('ERROR: duplicate key (SQLSTATE 23505)')],
  ])('número repetido (%s) → 409 sem dizer de quem é', async (_caso, causa) => {
    inserirCanal.mockRejectedValue(causa);

    const erro = await erroDe(cadastrarCanal(TENANT, { nome: 'V', phoneNumberId: '123456' }));

    expect(erro).toBeInstanceOf(AppError);
    expect(erro.statusCode).toBe(HTTP_STATUS.CONFLICT);
    expect(erro.code).toBe(ERROR_CODES.RESOURCE_CONFLICT);
    expect(erro.message).toBe('Este número já está cadastrado.');
    expect(erro.fields).toHaveProperty('phoneNumberId');
  });

  it('outro erro do banco passa como veio', async () => {
    const causa = new Error('conexão caiu');

    inserirCanal.mockRejectedValue(causa);

    const erro = await erroDe(cadastrarCanal(TENANT, { nome: 'V', phoneNumberId: '123456' }));

    expect(erro).toBe(causa);
  });
});

describe('editarCanal', () => {
  it('canal inexistente ou de outro tenant → 404', async () => {
    buscarCanal.mockResolvedValue(null);

    const erro = await erroDe(editarCanal(TENANT, CANAL, { nome: 'x' }));

    expect(erro.statusCode).toBe(HTTP_STATUS.NOT_FOUND);
    expect(atualizarCanal).not.toHaveBeenCalled();
  });

  it('manda só o que veio e cifra o token novo', async () => {
    buscarCanal.mockResolvedValue(canal());
    await editarCanal(TENANT, CANAL, { nome: 'Novo', token: TOKEN });

    const mudancas = atualizarCanal.mock.calls[0][2];

    expect(Object.keys(mudancas).sort()).toEqual(['nome', 'tokenCifrado']);
    expect(decifrarTokenDoCanal(mudancas.tokenCifrado)).toBe(TOKEN);
  });

  it('ativar com token já gravado funciona; sem token → 400 em estado', async () => {
    buscarCanal.mockResolvedValue(canal({ tokenConfigurado: true }));
    await editarCanal(TENANT, CANAL, { estado: 'ativo' });
    expect(atualizarCanal.mock.calls[0][2]).toEqual({ estado: 'ativo' });

    buscarCanal.mockResolvedValue(canal({ tokenConfigurado: false }));

    const erro = await erroDe(editarCanal(TENANT, CANAL, { estado: 'ativo' }));

    expect(erro.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(erro.fields).toHaveProperty('estado');
  });

  it('ativar com o token no mesmo corpo funciona', async () => {
    buscarCanal.mockResolvedValue(canal());
    await editarCanal(TENANT, CANAL, { estado: 'ativo', token: TOKEN });
    expect(atualizarCanal.mock.calls[0][2]).toMatchObject({ estado: 'ativo' });
  });

  it('apagar o token de canal ativo → 400 em fields.token', async () => {
    buscarCanal.mockResolvedValue(canal({ estado: 'ativo', tokenConfigurado: true }));

    const erro = await erroDe(editarCanal(TENANT, CANAL, { token: null }));

    expect(erro.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(erro.fields.token).toEqual(['Desative o canal antes de remover o token.']);
    expect(atualizarCanal).not.toHaveBeenCalled();
  });

  it('apagar o token junto com desativar funciona', async () => {
    buscarCanal.mockResolvedValue(canal({ estado: 'ativo', tokenConfigurado: true }));
    await editarCanal(TENANT, CANAL, { token: null, estado: 'inativo' });
    expect(atualizarCanal.mock.calls[0][2]).toEqual({ tokenCifrado: null, estado: 'inativo' });
  });

  it('apagar o token de canal inativo funciona', async () => {
    buscarCanal.mockResolvedValue(canal({ tokenConfigurado: true }));
    await editarCanal(TENANT, CANAL, { token: null });
    expect(atualizarCanal.mock.calls[0][2]).toEqual({ tokenCifrado: null });
  });

  it('trocar para um número já usado → 409', async () => {
    buscarCanal.mockResolvedValue(canal());
    atualizarCanal.mockRejectedValue(SQLSTATE_DUPLICADO);

    const erro = await erroDe(editarCanal(TENANT, CANAL, { phoneNumberId: '999999' }));

    expect(erro.statusCode).toBe(HTTP_STATUS.CONFLICT);
  });

  it('sumiu entre a leitura e a gravação → 404', async () => {
    buscarCanal.mockResolvedValue(canal());
    atualizarCanal.mockResolvedValue(null);

    const erro = await erroDe(editarCanal(TENANT, CANAL, { nome: 'x' }));

    expect(erro.statusCode).toBe(HTTP_STATUS.NOT_FOUND);
  });
});
