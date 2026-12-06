import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AppError } from '#core/errors/app-error.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { lerArquivoDeSaida } from './arquivo-de-saida.js';

const mocks = vi.hoisted(() => ({ urlAssinada: vi.fn() }));

vi.mock('#core/armazenamento/armazenamento.js', () => ({ urlAssinada: mocks.urlAssinada }));

const TENANT = '00000000-0000-4000-8000-000000000001';
const ARQUIVO = '00000000-0000-4000-8000-0000000000f1';
const URL_ASSINADA = 'https://armazenamento.exemplo.test/objeto?assinatura=1';
const OK = 200;
const FORBIDDEN = 403;
const NOT_FOUND = 404;
const SERVICE_UNAVAILABLE = 503;
const { Response } = globalThis;
const fetchOriginal = globalThis.fetch;
const TAMANHO = 3;
const BYTES = new Uint8Array(TAMANHO).fill(1);

/** @param {number} statusCode */
const appError = (statusCode) =>
  new AppError({ statusCode, code: ERROR_CODES.FORBIDDEN, message: 'x' });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.urlAssinada.mockResolvedValue({ url: URL_ASSINADA, expiraEm: 'x' });

  globalThis.fetch = /** @type {any} */ (
    vi.fn(
      async () =>
        new Response(BYTES, {
          status: OK,
          headers: { 'content-type': 'image/jpeg; charset=binary' },
        }),
    )
  );
});

afterEach(() => {
  globalThis.fetch = fetchOriginal;
});

describe('lerArquivoDeSaida', () => {
  it('pede a URL no tenant do pedido com o ator sistema e lê os bytes', async () => {
    const arquivo = await lerArquivoDeSaida({ tenantId: TENANT, arquivoId: ARQUIVO });

    expect(arquivo).toEqual({
      mime: 'image/jpeg',
      tamanho: BYTES.byteLength,
      conteudo: BYTES,
    });

    expect(mocks.urlAssinada).toHaveBeenCalledWith({
      tenantId: TENANT,
      arquivoId: ARQUIVO,
      ator: expect.objectContaining({ tenantId: TENANT, origem: 'sistema' }),
    });
  });

  it.each([
    [NOT_FOUND, 'midia_invalida', 'arquivo_indisponivel'],
    [FORBIDDEN, 'midia_invalida', 'arquivo_sem_permissao'],
    [SERVICE_UNAVAILABLE, 'rede', 'armazenamento_indisponivel'],
  ])('C5 responde %s → %s', async (status, codigo, codigoExterno) => {
    mocks.urlAssinada.mockRejectedValue(appError(status));

    await expect(lerArquivoDeSaida({ tenantId: TENANT, arquivoId: ARQUIVO })).rejects.toMatchObject(
      { codigo, codigoExterno },
    );

    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('download fora do ar → rede; 4xx → midia_invalida', async () => {
    globalThis.fetch = /** @type {any} */ (
      vi.fn(async () => {
        throw new TypeError('fetch failed');
      })
    );

    await expect(lerArquivoDeSaida({ tenantId: TENANT, arquivoId: ARQUIVO })).rejects.toMatchObject(
      { codigo: 'rede' },
    );

    globalThis.fetch = /** @type {any} */ (
      vi.fn(async () => new Response('', { status: NOT_FOUND }))
    );

    await expect(lerArquivoDeSaida({ tenantId: TENANT, arquivoId: ARQUIVO })).rejects.toMatchObject(
      { codigo: 'midia_invalida' },
    );
  });
});
