import { Buffer } from 'node:buffer';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AppError } from '#core/errors/app-error.js';
import { buscarFila } from '#modules/nucleo/atendimento/roteamento/roteamento.publico.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { buscarTokenCifradoDoCanal } from '../adapters/canais.repository.js';
import {
  atualizarCanal,
  buscarCanal,
  inserirCanal,
} from '../adapters/canais-cadastro.repository.js';
import { MENSAGENS_DA_POSSE } from '../posse/constants.js';
import { cadastrarCanal, editarCanal, vincularFilaDoCanal } from './canais.service.js';
import { cifrarTokenDoCanal, decifrarTokenDoCanal } from './canal-token.service.js';
import { conferirPosseDoNumero } from './posse-do-numero.service.js';

/** Regras do cadastro de canais, com o adapter mockado. */

vi.mock('../adapters/canais-cadastro.repository.js', () => ({
  listarCanais: vi.fn(),
  buscarCanal: vi.fn(),
  inserirCanal: vi.fn(),
  atualizarCanal: vi.fn(),
}));

vi.mock('../adapters/canais.repository.js', () => ({ buscarTokenCifradoDoCanal: vi.fn() }));

vi.mock('#modules/nucleo/atendimento/roteamento/roteamento.publico.js', () => ({
  buscarFila: vi.fn(),
}));

vi.mock('./posse-do-numero.service.js', () => ({ conferirPosseDoNumero: vi.fn() }));

const TENANT = '00000000-0000-4000-8000-000000000001';
const CANAL = '00000000-0000-4000-8000-0000000000c1';
const TOKEN = 'EAAG-token-de-teste-com-mais-de-vinte';
const TAMANHO_DA_CHAVE = 32;
const BYTE_DA_CHAVE = 7;
const CHAVE_DE_TESTE = Buffer.alloc(TAMANHO_DA_CHAVE, BYTE_DA_CHAVE).toString('base64');
const DATA = new Date('2026-01-02T03:04:05.000Z');
const SQLSTATE_DUPLICADO = { code: 'P2010', meta: { code: '23505' } };
const WABA = '9988776655';
const EXIBICAO_DA_META = '+55 11 4000-0000';
const DOIS_CANAIS = 2;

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
  conferirPosseDoNumero.mockResolvedValue({ numeroExibicao: null });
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

  it('ativar com token já gravado confere com ele; sem token → 400 em estado', async () => {
    buscarCanal.mockResolvedValue(canal({ tokenConfigurado: true, wabaId: WABA }));
    buscarTokenCifradoDoCanal.mockResolvedValue(cifrarTokenDoCanal(TOKEN));
    await editarCanal(TENANT, CANAL, { estado: 'ativo' });
    expect(atualizarCanal.mock.calls[0][2]).toEqual({ estado: 'ativo' });

    expect(conferirPosseDoNumero).toHaveBeenCalledWith({
      tenantId: TENANT,
      phoneNumberId: '123456',
      wabaId: WABA,
      token: TOKEN,
    });

    buscarCanal.mockResolvedValue(canal({ tokenConfigurado: false }));

    const erro = await erroDe(editarCanal(TENANT, CANAL, { estado: 'ativo' }));

    expect(erro.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(erro.fields).toHaveProperty('estado');
  });

  it('ativar com o token no mesmo corpo confere com o token novo', async () => {
    buscarCanal.mockResolvedValue(canal({ wabaId: WABA }));
    await editarCanal(TENANT, CANAL, { estado: 'ativo', token: TOKEN });
    expect(atualizarCanal.mock.calls[0][2]).toMatchObject({ estado: 'ativo' });
    expect(conferirPosseDoNumero.mock.calls[0][0].token).toBe(TOKEN);
    expect(buscarTokenCifradoDoCanal).not.toHaveBeenCalled();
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

describe('posse do número (R-30)', () => {
  const completo = { nome: 'Vendas', phoneNumberId: '123456', wabaId: WABA, token: TOKEN };

  it('criar com token e WABA: confere e grava, com o número de exibição da Meta', async () => {
    conferirPosseDoNumero.mockResolvedValue({ numeroExibicao: EXIBICAO_DA_META });

    await cadastrarCanal(TENANT, { ...completo, estado: 'ativo' });

    expect(conferirPosseDoNumero).toHaveBeenCalledWith({
      tenantId: TENANT,
      phoneNumberId: '123456',
      wabaId: WABA,
      token: TOKEN,
    });

    expect(inserirCanal.mock.calls[0][1]).toMatchObject({
      estado: 'ativo',
      numeroExibicao: EXIBICAO_DA_META,
    });
  });

  it('o número de exibição digitado vale mais que o da Meta', async () => {
    conferirPosseDoNumero.mockResolvedValue({ numeroExibicao: EXIBICAO_DA_META });
    await cadastrarCanal(TENANT, { ...completo, numeroExibicao: '(11) 4000-0000' });
    expect(inserirCanal.mock.calls[0][1].numeroExibicao).toBe('(11) 4000-0000');
  });

  it.each([
    ['token que não enxerga o número', 'token', MENSAGENS_DA_POSSE.TOKEN_NAO_ENXERGA_NUMERO],
    ['número fora do WABA', 'wabaId', MENSAGENS_DA_POSSE.NUMERO_FORA_DO_WABA],
  ])('%s → recusa sem gravar', async (_caso, campo, mensagem) => {
    conferirPosseDoNumero.mockRejectedValue(
      new AppError({
        statusCode: HTTP_STATUS.BAD_REQUEST,
        code: ERROR_CODES.CANAL_POSSE_NAO_CONFIRMADA,
        message: mensagem,
        fields: { [campo]: [mensagem] },
      }),
    );

    const erro = await erroDe(cadastrarCanal(TENANT, completo));

    expect(erro.code).toBe(ERROR_CODES.CANAL_POSSE_NAO_CONFIRMADA);
    expect(erro.fields[campo]).toEqual([mensagem]);
    expect(inserirCanal).not.toHaveBeenCalled();
  });

  it('Meta fora do ar → 503 sem gravar, na criação e na edição', async () => {
    conferirPosseDoNumero.mockRejectedValue(
      new AppError({
        statusCode: HTTP_STATUS.SERVICE_UNAVAILABLE,
        code: ERROR_CODES.EXTERNAL_SERVICE_UNAVAILABLE,
        message: MENSAGENS_DA_POSSE.META_FORA,
      }),
    );

    const naCriacao = await erroDe(cadastrarCanal(TENANT, completo));

    buscarCanal.mockResolvedValue(canal({ wabaId: WABA }));

    const naEdicao = await erroDe(editarCanal(TENANT, CANAL, { token: TOKEN }));

    expect(naCriacao.statusCode).toBe(HTTP_STATUS.SERVICE_UNAVAILABLE);
    expect(naEdicao.statusCode).toBe(HTTP_STATUS.SERVICE_UNAVAILABLE);
    expect(inserirCanal).not.toHaveBeenCalled();
    expect(atualizarCanal).not.toHaveBeenCalled();
  });

  it('sem token ou sem WABA, cria inativo sem chamar a Meta', async () => {
    await cadastrarCanal(TENANT, { nome: 'V', phoneNumberId: '123456', wabaId: WABA });
    await cadastrarCanal(TENANT, { nome: 'V', phoneNumberId: '123456', token: TOKEN });

    expect(conferirPosseDoNumero).not.toHaveBeenCalled();
    expect(inserirCanal).toHaveBeenCalledTimes(DOIS_CANAIS);
  });

  it('ativar sem WABA → 400 em fields.wabaId, sem chamar a Meta nem gravar', async () => {
    const naCriacao = await erroDe(
      cadastrarCanal(TENANT, { nome: 'V', phoneNumberId: '1', token: TOKEN, estado: 'ativo' }),
    );

    buscarCanal.mockResolvedValue(canal({ tokenConfigurado: true }));

    const naEdicao = await erroDe(editarCanal(TENANT, CANAL, { estado: 'ativo' }));

    for (const erro of [naCriacao, naEdicao]) {
      expect(erro.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
      expect(erro.fields).toEqual({ wabaId: [MENSAGENS_DA_POSSE.WABA_PARA_ATIVAR] });
    }

    expect(conferirPosseDoNumero).not.toHaveBeenCalled();
    expect(inserirCanal).not.toHaveBeenCalled();
    expect(atualizarCanal).not.toHaveBeenCalled();
  });

  it.each([
    ['phoneNumberId', { phoneNumberId: '777777' }, '777777', WABA],
    ['wabaId', { wabaId: '1112223334' }, '123456', '1112223334'],
  ])('edição que muda %s confere com o token guardado', async (_c, corpo, numero, waba) => {
    buscarCanal.mockResolvedValue(canal({ estado: 'ativo', tokenConfigurado: true, wabaId: WABA }));
    buscarTokenCifradoDoCanal.mockResolvedValue(cifrarTokenDoCanal(TOKEN));

    await editarCanal(TENANT, CANAL, corpo);

    expect(conferirPosseDoNumero).toHaveBeenCalledWith({
      tenantId: TENANT,
      phoneNumberId: numero,
      wabaId: waba,
      token: TOKEN,
    });
  });

  it('trocar o número de canal ativo grava o número de exibição novo da Meta', async () => {
    buscarCanal.mockResolvedValue(
      canal({ estado: 'ativo', tokenConfigurado: true, wabaId: WABA, numeroExibicao: 'antigo' }),
    );

    buscarTokenCifradoDoCanal.mockResolvedValue(cifrarTokenDoCanal(TOKEN));
    conferirPosseDoNumero.mockResolvedValue({ numeroExibicao: EXIBICAO_DA_META });

    await editarCanal(TENANT, CANAL, { phoneNumberId: '777777' });

    expect(atualizarCanal.mock.calls[0][2]).toEqual({
      phoneNumberId: '777777',
      numeroExibicao: EXIBICAO_DA_META,
    });
  });

  it('edição que não muda IDs nem token não chama a Meta', async () => {
    buscarCanal.mockResolvedValue(canal({ estado: 'ativo', tokenConfigurado: true, wabaId: WABA }));

    await editarCanal(TENANT, CANAL, {
      nome: 'Outro nome',
      numeroExibicao: '(11) 1',
      phoneNumberId: '123456',
      wabaId: WABA,
      estado: 'ativo',
    });

    expect(conferirPosseDoNumero).not.toHaveBeenCalled();
    expect(buscarTokenCifradoDoCanal).not.toHaveBeenCalled();
    expect(atualizarCanal).toHaveBeenCalledTimes(1);
  });

  it('o token não aparece na resposta nem em log', async () => {
    const espioes = ['log', 'info', 'warn', 'error', 'debug'].map((nivel) =>
      vi.spyOn(console, nivel).mockImplementation(() => {}),
    );

    inserirCanal.mockResolvedValue(canal({ tokenConfigurado: true, wabaId: WABA }));

    const resposta = await cadastrarCanal(TENANT, completo);

    expect(JSON.stringify(resposta)).not.toContain(TOKEN);
    expect(JSON.stringify(espioes.map((espiao) => espiao.mock.calls))).not.toContain(TOKEN);
    espioes.forEach((espiao) => espiao.mockRestore());
  });
});

describe('vincularFilaDoCanal (S3-C06)', () => {
  const FILA = '00000000-0000-4000-8000-0000000000f1';

  beforeEach(() => {
    buscarCanal.mockResolvedValue(canal());
    buscarFila.mockResolvedValue({ id: FILA });
    atualizarCanal.mockResolvedValue(canal({ filaId: FILA }));
  });

  it('grava só a fila, sem conferir a posse na Meta', async () => {
    await expect(vincularFilaDoCanal(TENANT, CANAL, { filaId: FILA })).resolves.toMatchObject({
      filaId: FILA,
    });

    expect(buscarFila).toHaveBeenCalledWith(TENANT, FILA);
    expect(atualizarCanal).toHaveBeenCalledWith(TENANT, CANAL, { filaId: FILA });
    expect(conferirPosseDoNumero).not.toHaveBeenCalled();
  });

  it('`null` tira o vínculo sem procurar fila', async () => {
    await vincularFilaDoCanal(TENANT, CANAL, { filaId: null });

    expect(buscarFila).not.toHaveBeenCalled();
    expect(atualizarCanal).toHaveBeenCalledWith(TENANT, CANAL, { filaId: null });
  });

  it('fila que não é do tenant: 400 em filaId, nada gravado', async () => {
    buscarFila.mockResolvedValue(null);

    const erro = await erroDe(vincularFilaDoCanal(TENANT, CANAL, { filaId: FILA }));

    expect(erro.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(erro.fields.filaId).toBeDefined();
    expect(atualizarCanal).not.toHaveBeenCalled();
  });

  it('canal que não é do tenant: 404', async () => {
    buscarCanal.mockResolvedValue(null);

    const erro = await erroDe(vincularFilaDoCanal(TENANT, CANAL, { filaId: FILA }));

    expect(erro.statusCode).toBe(HTTP_STATUS.NOT_FOUND);
    expect(atualizarCanal).not.toHaveBeenCalled();
  });
});
