import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HTTP_STATUS } from '#shared/constants/index.js';

import { CONFERENCIA_NA_GRAPH } from '../posse/constants.js';
import { ErroDaGraph } from './graph-api.provider.js';
import { buscarNumeroNaGraph, listarNumerosDoWabaNaGraph } from './posse-do-numero.provider.js';

/** Leituras da Graph na conferência de posse (R-30), com `globalThis.fetch` falso: sem rede. */

const GRAPH = 'https://graph.exemplo.test/v23.0';
const TOKEN = 'EAAG-token-de-teste-com-mais-de-vinte';
const NUMERO = '1234567890';
const WABA = '9988776655';
const BAD_GATEWAY = 502;
const CODIGO_META_PARAMETRO = 100;
const DUAS_CHAMADAS = 2;

/** @param {number} status @param {unknown} corpo */
const resposta = (status, corpo) =>
  new globalThis.Response(JSON.stringify(corpo), {
    status,
    headers: { 'content-type': 'application/json' },
  });

let fetchFalso;

beforeEach(() => {
  fetchFalso = vi.fn();
  vi.stubGlobal('fetch', fetchFalso);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** @param {Promise<unknown>} promessa */
const erroDe = (promessa) =>
  promessa.then(
    () => null,
    (erro) => erro,
  );

describe('buscarNumeroNaGraph', () => {
  it('pede os campos do número com o token só no cabeçalho', async () => {
    fetchFalso.mockResolvedValue(
      resposta(HTTP_STATUS.OK, {
        id: NUMERO,
        display_phone_number: '+55 11 4000-0000',
        verified_name: 'X',
      }),
    );

    const numero = await buscarNumeroNaGraph({
      graphUrl: GRAPH,
      phoneNumberId: NUMERO,
      token: TOKEN,
    });
    const [url, opcoes] = fetchFalso.mock.calls[0];

    expect(numero).toEqual({ id: NUMERO, numeroExibicao: '+55 11 4000-0000', nomeVerificado: 'X' });
    expect(url).toBe(`${GRAPH}/${NUMERO}?fields=id%2Cdisplay_phone_number%2Cverified_name`);
    expect(url).not.toContain(TOKEN);
    expect(opcoes.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(opcoes.signal).toBeInstanceOf(globalThis.AbortSignal);
  });

  it('4xx lança não transitório com status e error.code, sem a mensagem da Meta', async () => {
    fetchFalso.mockResolvedValue(
      resposta(HTTP_STATUS.BAD_REQUEST, {
        error: {
          code: CODIGO_META_PARAMETRO,
          message: 'Unsupported get request. Object 123 dono X',
        },
      }),
    );

    const erro = await erroDe(
      buscarNumeroNaGraph({ graphUrl: GRAPH, phoneNumberId: NUMERO, token: TOKEN }),
    );

    expect(erro).toBeInstanceOf(ErroDaGraph);
    expect(erro.transitorio).toBe(false);

    expect(erro.detalhes).toMatchObject({
      status: HTTP_STATUS.BAD_REQUEST,
      codigoMeta: CODIGO_META_PARAMETRO,
    });

    expect(JSON.stringify({ ...erro, message: erro.message })).not.toContain('dono X');
    expect(fetchFalso).toHaveBeenCalledTimes(1);
  });

  it('5xx tenta de novo uma vez só', async () => {
    fetchFalso
      .mockResolvedValueOnce(resposta(BAD_GATEWAY, {}))
      .mockResolvedValueOnce(resposta(HTTP_STATUS.SERVICE_UNAVAILABLE, {}));

    const erro = await erroDe(
      buscarNumeroNaGraph({ graphUrl: GRAPH, phoneNumberId: NUMERO, token: TOKEN }),
    );

    expect(erro.transitorio).toBe(true);
    expect(fetchFalso).toHaveBeenCalledTimes(1 + CONFERENCIA_NA_GRAPH.NOVAS_TENTATIVAS);
  });

  it('erro de rede na primeira e sucesso na segunda devolve o número', async () => {
    fetchFalso
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce(resposta(HTTP_STATUS.OK, { id: NUMERO }));

    const numero = await buscarNumeroNaGraph({
      graphUrl: GRAPH,
      phoneNumberId: NUMERO,
      token: TOKEN,
    });

    expect(numero.id).toBe(NUMERO);
    expect(fetchFalso).toHaveBeenCalledTimes(DUAS_CHAMADAS);
  });

  it('429 não tenta de novo', async () => {
    fetchFalso.mockResolvedValue(resposta(HTTP_STATUS.TOO_MANY_REQUESTS, {}));

    const erro = await erroDe(
      buscarNumeroNaGraph({ graphUrl: GRAPH, phoneNumberId: NUMERO, token: TOKEN }),
    );

    expect(erro.transitorio).toBe(true);
    expect(fetchFalso).toHaveBeenCalledTimes(1);
  });

  it('timeout aborta o pedido em TIMEOUT_MS', async () => {
    vi.useFakeTimers();

    fetchFalso.mockImplementation(
      (_url, { signal }) =>
        new Promise((_resolver, rejeitar) => {
          signal.addEventListener('abort', () =>
            rejeitar(Object.assign(new Error('aborted'), { name: 'AbortError' })),
          );
        }),
    );

    const promessa = erroDe(
      buscarNumeroNaGraph({ graphUrl: GRAPH, phoneNumberId: NUMERO, token: TOKEN }),
    );

    await vi.advanceTimersByTimeAsync(
      CONFERENCIA_NA_GRAPH.TIMEOUT_MS * (1 + CONFERENCIA_NA_GRAPH.NOVAS_TENTATIVAS),
    );

    const erro = await promessa;

    expect(erro).toBeInstanceOf(ErroDaGraph);
    expect(erro.codigo).toBe('AbortError');
    expect(erro.transitorio).toBe(true);
  });
});

describe('listarNumerosDoWabaNaGraph', () => {
  it('segue a paginação pelo cursor, no host configurado', async () => {
    fetchFalso
      .mockResolvedValueOnce(
        resposta(HTTP_STATUS.OK, {
          data: [{ id: '111' }],
          paging: { cursors: { after: 'CUR1' }, next: 'https://outro-host.test/roubo' },
        }),
      )
      .mockResolvedValueOnce(
        resposta(HTTP_STATUS.OK, { data: [{ id: NUMERO }], paging: { cursors: {} } }),
      );

    const ids = await listarNumerosDoWabaNaGraph({ graphUrl: GRAPH, wabaId: WABA, token: TOKEN });

    expect(ids).toEqual(['111', NUMERO]);
    expect(fetchFalso.mock.calls[0][0]).toBe(`${GRAPH}/${WABA}/phone_numbers?fields=id`);
    expect(fetchFalso.mock.calls[1][0]).toBe(`${GRAPH}/${WABA}/phone_numbers?fields=id&after=CUR1`);
  });

  it('para no máximo de páginas', async () => {
    fetchFalso.mockImplementation(async () =>
      resposta(HTTP_STATUS.OK, {
        data: [{ id: '1' }],
        paging: { cursors: { after: 'X' }, next: 'n' },
      }),
    );

    await listarNumerosDoWabaNaGraph({ graphUrl: GRAPH, wabaId: WABA, token: TOKEN });

    expect(fetchFalso).toHaveBeenCalledTimes(CONFERENCIA_NA_GRAPH.MAX_PAGINAS);
  });
});
