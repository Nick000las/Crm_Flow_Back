import { randomUUID } from 'node:crypto';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { ErroDaGraph } from '../adapters/graph-api.provider.js';
import {
  buscarNumeroNaGraph,
  listarNumerosDoWabaNaGraph,
} from '../adapters/posse-do-numero.provider.js';
import { LIMITE_DE_CONFERENCIAS, MENSAGENS_DA_POSSE } from '../posse/constants.js';
import { conferirPosseDoNumero } from './posse-do-numero.service.js';

/** Conferência de posse (R-30) com a Graph mockada: sem rede. */

vi.mock('#core/config/env.js', () => ({
  loadEnv: () => ({ WHATSAPP_GRAPH_URL: 'https://graph.exemplo.test/v23.0' }),
}));

vi.mock('../adapters/posse-do-numero.provider.js', () => ({
  buscarNumeroNaGraph: vi.fn(),
  listarNumerosDoWabaNaGraph: vi.fn(),
}));

const TOKEN = 'EAAG-token-de-teste-com-mais-de-vinte';
const NUMERO = '1234567890';
const WABA = '9988776655';
const CODIGO_META_PARAMETRO = 100;
const CODIGO_META_TOKEN = 190;

/** Contador em memória: um tenant novo por teste não herda conferências. */
const pedido = (extra = {}) => ({
  tenantId: randomUUID(),
  phoneNumberId: NUMERO,
  wabaId: WABA,
  token: TOKEN,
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

  buscarNumeroNaGraph.mockResolvedValue({
    id: NUMERO,
    numeroExibicao: '+55 11 4000-0000',
    nomeVerificado: 'Empresa',
  });

  listarNumerosDoWabaNaGraph.mockResolvedValue(['111', NUMERO]);
});

describe('conferirPosseDoNumero', () => {
  it('token enxerga o número e o número é do WABA → devolve o número de exibição', async () => {
    await expect(conferirPosseDoNumero(pedido())).resolves.toEqual({
      numeroExibicao: '+55 11 4000-0000',
    });

    expect(buscarNumeroNaGraph).toHaveBeenCalledWith(
      expect.objectContaining({ phoneNumberId: NUMERO, token: TOKEN }),
    );

    expect(listarNumerosDoWabaNaGraph).toHaveBeenCalledWith(
      expect.objectContaining({ wabaId: WABA, token: TOKEN }),
    );
  });

  it.each([HTTP_STATUS.BAD_REQUEST, HTTP_STATUS.FORBIDDEN, HTTP_STATUS.NOT_FOUND])(
    'Meta %i no número → 400 em fields.token',
    async (status) => {
      buscarNumeroNaGraph.mockRejectedValue(
        new ErroDaGraph(`http_${status}`, false, undefined, {
          status,
          codigoMeta: CODIGO_META_PARAMETRO,
        }),
      );

      const erro = await erroDe(conferirPosseDoNumero(pedido()));

      expect(erro.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
      expect(erro.code).toBe(ERROR_CODES.CANAL_POSSE_NAO_CONFIRMADA);
      expect(erro.message).toBe(MENSAGENS_DA_POSSE.TOKEN_NAO_ENXERGA_NUMERO);
      expect(erro.fields).toEqual({ token: [MENSAGENS_DA_POSSE.TOKEN_NAO_ENXERGA_NUMERO] });
      expect(listarNumerosDoWabaNaGraph).not.toHaveBeenCalled();
    },
  );

  it('token inválido (401 ou código 190) → fields.token com o texto de token expirado', async () => {
    buscarNumeroNaGraph.mockRejectedValue(
      new ErroDaGraph('http_400', false, undefined, {
        status: HTTP_STATUS.BAD_REQUEST,
        codigoMeta: CODIGO_META_TOKEN,
      }),
    );

    const erro = await erroDe(conferirPosseDoNumero(pedido()));

    expect(erro.fields).toEqual({ token: [MENSAGENS_DA_POSSE.TOKEN_INVALIDO] });
  });

  it('a Meta devolve outro id → tratado como token que não enxerga', async () => {
    buscarNumeroNaGraph.mockResolvedValue({
      id: '555',
      numeroExibicao: null,
      nomeVerificado: null,
    });

    const erro = await erroDe(conferirPosseDoNumero(pedido()));

    expect(erro.fields).toHaveProperty('token');
  });

  it('número fora do WABA → 400 em fields.wabaId', async () => {
    listarNumerosDoWabaNaGraph.mockResolvedValue(['111', '222']);

    const erro = await erroDe(conferirPosseDoNumero(pedido()));

    expect(erro.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(erro.code).toBe(ERROR_CODES.CANAL_POSSE_NAO_CONFIRMADA);
    expect(erro.fields).toEqual({ wabaId: [MENSAGENS_DA_POSSE.NUMERO_FORA_DO_WABA] });
  });

  it('token não enxerga o WABA → 400 em fields.wabaId', async () => {
    listarNumerosDoWabaNaGraph.mockRejectedValue(
      new ErroDaGraph('http_403', false, undefined, { status: HTTP_STATUS.FORBIDDEN }),
    );

    const erro = await erroDe(conferirPosseDoNumero(pedido()));

    expect(erro.fields).toEqual({ wabaId: [MENSAGENS_DA_POSSE.TOKEN_NAO_ENXERGA_WABA] });
  });

  it.each([
    ['rede', new ErroDaGraph('TypeError', true)],
    [
      '5xx',
      new ErroDaGraph('http_500', true, undefined, { status: HTTP_STATUS.INTERNAL_SERVER_ERROR }),
    ],
    [
      '429',
      new ErroDaGraph('http_429', true, undefined, { status: HTTP_STATUS.TOO_MANY_REQUESTS }),
    ],
  ])('Meta fora (%s) → 503 EXTERNAL_SERVICE_UNAVAILABLE sem causa', async (_caso, falha) => {
    listarNumerosDoWabaNaGraph.mockRejectedValue(falha);

    const erro = await erroDe(conferirPosseDoNumero(pedido()));

    expect(erro.statusCode).toBe(HTTP_STATUS.SERVICE_UNAVAILABLE);
    expect(erro.code).toBe(ERROR_CODES.EXTERNAL_SERVICE_UNAVAILABLE);
    expect(erro.message).toBe(MENSAGENS_DA_POSSE.META_FORA);
    expect(erro.details).toEqual({ motivo: 'meta_indisponivel' });
    expect(erro.cause).toBeUndefined();
  });

  it('erro que não é da Graph passa como veio', async () => {
    const bug = new TypeError('bug');

    buscarNumeroNaGraph.mockRejectedValue(bug);

    await expect(conferirPosseDoNumero(pedido())).rejects.toBe(bug);
  });

  it('passou do limite por tenant → 429 RATE_LIMITED sem chamar a Meta; outro tenant segue', async () => {
    const tenantId = randomUUID();

    for (let vez = 0; vez < LIMITE_DE_CONFERENCIAS.MAXIMO; vez += 1) {
      await conferirPosseDoNumero(pedido({ tenantId }));
    }

    vi.clearAllMocks();

    const erro = await erroDe(conferirPosseDoNumero(pedido({ tenantId })));

    expect(erro.statusCode).toBe(HTTP_STATUS.TOO_MANY_REQUESTS);
    expect(erro.code).toBe(ERROR_CODES.RATE_LIMITED);
    expect(Number(erro.headers['Retry-After'])).toBeGreaterThan(0);
    expect(buscarNumeroNaGraph).not.toHaveBeenCalled();

    await expect(conferirPosseDoNumero(pedido())).resolves.toBeTruthy();
  });

  it('o token não aparece em erro nem em log', async () => {
    const espioes = ['log', 'info', 'warn', 'error', 'debug'].map((nivel) =>
      vi.spyOn(console, nivel).mockImplementation(() => {}),
    );

    buscarNumeroNaGraph.mockRejectedValue(
      new ErroDaGraph('http_403', false, undefined, { status: HTTP_STATUS.FORBIDDEN }),
    );

    const erro = await erroDe(conferirPosseDoNumero(pedido()));
    const chamadas = JSON.stringify(espioes.map((espiao) => espiao.mock.calls));

    expect(JSON.stringify({ ...erro, message: erro.message })).not.toContain(TOKEN);
    expect(chamadas).not.toContain(TOKEN);
    espioes.forEach((espiao) => espiao.mockRestore());
  });
});
