import { Buffer } from 'node:buffer';
import { randomBytes } from 'node:crypto';

import { UnrecoverableError } from 'bullmq';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TETO_POR_ARQUIVO_BYTES } from '#core/armazenamento/constants.js';
import { erroDeArquivoRecusado } from '#core/armazenamento/tipos.js';

import { cifrarTokenDoCanal, decifrarTokenDoCanal } from './canal-token.service.js';
import { baixarMidia } from './midia.service.js';

const mocks = vi.hoisted(() => ({
  buscarTokenCifradoDoCanal: vi.fn(),
  buscarMidiaDaMensagem: vi.fn(),
  gravarArquivoDaMensagem: vi.fn(),
  marcarMidiaIndisponivel: vi.fn(),
  guardarArquivo: vi.fn(),
  excluirArquivo: vi.fn(),
  enfileirarTranscricao: vi.fn(),
  enfileirarLeituraDeImagem: vi.fn(),
  enfileirarLeituraDeDocumento: vi.fn(),
}));

vi.mock('../adapters/filas.repository.js', () => ({
  enfileirarTranscricao: mocks.enfileirarTranscricao,
  enfileirarLeituraDeImagem: mocks.enfileirarLeituraDeImagem,
  enfileirarLeituraDeDocumento: mocks.enfileirarLeituraDeDocumento,
}));

vi.mock('../adapters/canais.repository.js', () => ({
  buscarTokenCifradoDoCanal: mocks.buscarTokenCifradoDoCanal,
}));

vi.mock('../adapters/midia.repository.js', () => ({
  buscarMidiaDaMensagem: mocks.buscarMidiaDaMensagem,
  gravarArquivoDaMensagem: mocks.gravarArquivoDaMensagem,
  marcarMidiaIndisponivel: mocks.marcarMidiaIndisponivel,
}));

vi.mock('#core/armazenamento/armazenamento.js', () => ({
  guardarArquivo: mocks.guardarArquivo,
  excluirArquivo: mocks.excluirArquivo,
}));

const BYTES_DA_CHAVE = 32;
const TENANT = '00000000-0000-4000-8000-000000000001';
const CANAL = '00000000-0000-4000-8000-0000000000c1';
const MENSAGEM = '00000000-0000-4000-8000-0000000000a1';
const ARQUIVO = '00000000-0000-4000-8000-0000000000f1';
const TOKEN = 'EAAG-token-ficticio';
const GRAPH = 'https://graph.exemplo.test/v23.0';
const URL_DA_MIDIA = 'https://lookaside.exemplo.test/midia?id=1';
// Começo de um JPEG (FF D8 FF E0) e mais bytes até 12.
const JPEG = Buffer.from('ffd8ffe00000000000000000', 'hex');
const OK = 200;
const NOT_FOUND = 404;
const TOO_MANY = 429;
const BAD_GATEWAY = 502;
const SERVICE_UNAVAILABLE = 503;
const DUAS_CHAMADAS = 2;
const { Response } = globalThis;
const JOB = { tenantId: TENANT, canalId: CANAL, mensagemId: MENSAGEM, mediaId: '3001', mime: null };

const ambienteOriginal = process.env.CANAL_TOKEN_KEY;

/** @param {{ metadados?: object, statusMeta?: number, statusDownload?: number, url?: string }} [opcoes] */
function fetchFalso({ metadados = {}, statusMeta = OK, statusDownload = OK } = {}) {
  return vi.fn(async (url) => {
    if (String(url).startsWith(GRAPH)) {
      return new Response(
        JSON.stringify({
          url: URL_DA_MIDIA,
          mime_type: 'image/jpeg',
          file_size: JPEG.length,
          ...metadados,
        }),
        { status: statusMeta },
      );
    }

    return new Response(JPEG, { status: statusDownload });
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  process.env.CANAL_TOKEN_KEY = randomBytes(BYTES_DA_CHAVE).toString('base64');
  mocks.buscarMidiaDaMensagem.mockResolvedValue({ arquivoId: null, erroCodigo: null });
  mocks.gravarArquivoDaMensagem.mockResolvedValue(true);
  mocks.buscarTokenCifradoDoCanal.mockResolvedValue(cifrarTokenDoCanal(TOKEN));

  mocks.guardarArquivo.mockImplementation(async ({ stream }) => {
    for await (const pedaco of stream) {
      void pedaco;
    }

    return { arquivoId: ARQUIVO, estado: 'disponivel' };
  });
});

afterEach(() => {
  vi.unstubAllGlobals();

  if (ambienteOriginal === undefined) {
    delete process.env.CANAL_TOKEN_KEY;
  } else {
    process.env.CANAL_TOKEN_KEY = ambienteOriginal;
  }
});

describe('token do canal (cifra)', () => {
  it('ida e volta; o guardado não contém o token', () => {
    const guardado = cifrarTokenDoCanal(TOKEN);

    expect(guardado).not.toContain(TOKEN);
    expect(decifrarTokenDoCanal(guardado)).toBe(TOKEN);
  });

  it('sem CANAL_TOKEN_KEY: 503', () => {
    expect(() => cifrarTokenDoCanal(TOKEN, {})).toThrow(
      expect.objectContaining({
        statusCode: SERVICE_UNAVAILABLE,
        code: 'EXTERNAL_SERVICE_UNAVAILABLE',
      }),
    );
  });

  it('outra chave não decifra', () => {
    const guardado = cifrarTokenDoCanal(TOKEN);
    const outra = { CANAL_TOKEN_KEY: randomBytes(BYTES_DA_CHAVE).toString('base64') };

    expect(() => decifrarTokenDoCanal(guardado, outra)).toThrow();
  });
});

describe('baixarMidia', () => {
  it('busca na Graph com Bearer, guarda no módulo atendimento e aponta a mensagem', async () => {
    const fetch = fetchFalso();

    vi.stubGlobal('fetch', fetch);

    const resultado = await baixarMidia(JOB, { graphUrl: GRAPH });

    expect(resultado).toEqual({ resultado: 'baixada', arquivoId: ARQUIVO });
    expect(fetch).toHaveBeenCalledTimes(DUAS_CHAMADAS);
    expect(fetch.mock.calls[0][0]).toBe(`${GRAPH}/3001`);
    expect(fetch.mock.calls[0][1].headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(fetch.mock.calls[1][0]).toBe(URL_DA_MIDIA);

    expect(mocks.guardarArquivo).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: TENANT,
        modulo: 'atendimento',
        mime: 'image/jpeg',
        nome: `${MENSAGEM}.jpg`,
      }),
    );

    expect(mocks.gravarArquivoDaMensagem).toHaveBeenCalledWith(TENANT, MENSAGEM, ARQUIVO);
    expect(mocks.marcarMidiaIndisponivel).not.toHaveBeenCalled();
  });

  it('mensagem resolvida durante o download (ex.: anonimizada): exclui o arquivo novo', async () => {
    vi.stubGlobal('fetch', fetchFalso());
    mocks.gravarArquivoDaMensagem.mockResolvedValueOnce(false);

    const resultado = await baixarMidia(JOB, { graphUrl: GRAPH });

    expect(resultado).toEqual({ resultado: 'ja_resolvida' });
    expect(mocks.excluirArquivo).toHaveBeenCalledWith({ tenantId: TENANT, arquivoId: ARQUIVO });
    expect(mocks.marcarMidiaIndisponivel).not.toHaveBeenCalled();
  });

  it('áudio enfileira a transcrição; imagem enfileira a leitura (S2-D05), e uma não faz a outra', async () => {
    vi.stubGlobal('fetch', fetchFalso());

    mocks.buscarMidiaDaMensagem.mockResolvedValue({
      tipo: 'imagem',
      arquivoId: null,
      erroCodigo: null,
    });

    mocks.guardarArquivo.mockResolvedValue({ arquivoId: ARQUIVO });
    await baixarMidia(JOB, { graphUrl: GRAPH });
    expect(mocks.enfileirarTranscricao).not.toHaveBeenCalled();

    expect(mocks.enfileirarLeituraDeImagem).toHaveBeenCalledWith({
      tenantId: TENANT,
      mensagemId: MENSAGEM,
    });

    mocks.enfileirarLeituraDeImagem.mockClear();

    vi.stubGlobal('fetch', fetchFalso({ metadados: { mime_type: 'audio/ogg' } }));

    mocks.buscarMidiaDaMensagem.mockResolvedValue({
      tipo: 'audio',
      arquivoId: null,
      erroCodigo: null,
    });

    mocks.guardarArquivo.mockResolvedValue({ arquivoId: ARQUIVO });
    await baixarMidia(JOB, { graphUrl: GRAPH });

    expect(mocks.enfileirarTranscricao).toHaveBeenCalledWith({
      tenantId: TENANT,
      mensagemId: MENSAGEM,
    });

    expect(mocks.enfileirarLeituraDeImagem).not.toHaveBeenCalled();
  });

  it('documento guardado: enfileira a leitura do documento, na fila dele (S3-F04)', async () => {
    mocks.buscarMidiaDaMensagem.mockResolvedValue({
      tipo: 'documento',
      arquivoId: ARQUIVO,
      erroCodigo: null,
    });

    await baixarMidia(JOB, { graphUrl: GRAPH });

    expect(mocks.enfileirarLeituraDeDocumento).toHaveBeenCalledWith({
      tenantId: TENANT,
      mensagemId: MENSAGEM,
    });

    expect(mocks.enfileirarLeituraDeImagem).not.toHaveBeenCalled();
  });

  it('áudio já guardado (job repetido): enfileira de novo, que é idempotente', async () => {
    mocks.buscarMidiaDaMensagem.mockResolvedValue({
      tipo: 'audio',
      arquivoId: ARQUIVO,
      erroCodigo: null,
    });

    expect(await baixarMidia(JOB, { graphUrl: GRAPH })).toEqual({ resultado: 'ja_resolvida' });
    expect(mocks.enfileirarTranscricao).toHaveBeenCalledTimes(1);
  });

  it('idempotente: mensagem que já tem arquivo não busca nada', async () => {
    const fetch = fetchFalso();

    vi.stubGlobal('fetch', fetch);
    mocks.buscarMidiaDaMensagem.mockResolvedValue({ arquivoId: ARQUIVO, erroCodigo: null });
    expect(await baixarMidia(JOB, { graphUrl: GRAPH })).toEqual({ resultado: 'ja_resolvida' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    ['MIME fora da lista', { metadados: { mime_type: 'image/gif' } }],
    ['acima do teto', { metadados: { file_size: TETO_POR_ARQUIVO_BYTES + 1 } }],
    ['URL sem https', { metadados: { url: 'http://lookaside.exemplo.test/x' } }],
    ['404 da Graph', { statusMeta: NOT_FOUND }],
  ])('%s: falha final, midia_indisponivel, sem nova tentativa', async (_caso, opcoes) => {
    vi.stubGlobal('fetch', fetchFalso(opcoes));
    await expect(baixarMidia(JOB, { graphUrl: GRAPH })).rejects.toBeInstanceOf(UnrecoverableError);
    expect(mocks.marcarMidiaIndisponivel).toHaveBeenCalledWith(TENANT, MENSAGEM);
    expect(mocks.gravarArquivoDaMensagem).not.toHaveBeenCalled();
  });

  it('recusa do armazenamento (400 de arquivo): falha final', async () => {
    vi.stubGlobal('fetch', fetchFalso());

    mocks.guardarArquivo.mockRejectedValue(
      erroDeArquivoRecusado('conteudo', 'assinatura_nao_bate', 'x'),
    );

    await expect(baixarMidia(JOB, { graphUrl: GRAPH })).rejects.toBeInstanceOf(UnrecoverableError);
    expect(mocks.marcarMidiaIndisponivel).toHaveBeenCalledWith(TENANT, MENSAGEM);
  });

  it('canal sem token: falha final', async () => {
    vi.stubGlobal('fetch', fetchFalso());
    mocks.buscarTokenCifradoDoCanal.mockResolvedValue(null);
    await expect(baixarMidia(JOB, { graphUrl: GRAPH })).rejects.toBeInstanceOf(UnrecoverableError);
  });

  it.each([
    ['429', { statusMeta: TOO_MANY }],
    ['5xx no download', { statusDownload: BAD_GATEWAY }],
  ])('%s: relança para nova tentativa, sem marcar', async (_caso, opcoes) => {
    vi.stubGlobal('fetch', fetchFalso(opcoes));

    const erro = await baixarMidia(JOB, { graphUrl: GRAPH }).catch((e) => e);

    expect(erro).not.toBeInstanceOf(UnrecoverableError);
    expect(mocks.marcarMidiaIndisponivel).not.toHaveBeenCalled();
  });

  it('erro de rede na última tentativa: marca midia_indisponivel e relança', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('fetch failed');
      }),
    );

    await expect(baixarMidia(JOB, { graphUrl: GRAPH, tentativaFinal: true })).rejects.toThrow();
    expect(mocks.marcarMidiaIndisponivel).toHaveBeenCalledWith(TENANT, MENSAGEM);
  });

  it('cota estourada: aponta para o arquivo indisponível (comportamento do B5)', async () => {
    vi.stubGlobal('fetch', fetchFalso());
    mocks.guardarArquivo.mockResolvedValue({ arquivoId: ARQUIVO, estado: 'indisponivel' });

    expect(await baixarMidia(JOB, { graphUrl: GRAPH })).toEqual({
      resultado: 'baixada',
      arquivoId: ARQUIVO,
    });

    expect(mocks.gravarArquivoDaMensagem).toHaveBeenCalledWith(TENANT, MENSAGEM, ARQUIVO);
  });

  it('o log não leva o token', async () => {
    vi.stubGlobal('fetch', fetchFalso({ statusMeta: NOT_FOUND }));
    await baixarMidia(JOB, { graphUrl: GRAPH }).catch(() => {});

    const logs = vi.mocked(console.warn).mock.calls.flat().join(' ');

    expect(logs).toContain(MENSAGEM);
    expect(logs).not.toContain(TOKEN);
  });
});
