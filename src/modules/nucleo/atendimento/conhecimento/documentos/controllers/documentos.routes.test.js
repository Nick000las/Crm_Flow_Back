import { Buffer } from 'node:buffer';

import Fastify from 'fastify';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { registerErrorHandlers } from '#core/errors/error-handler.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { LIMITES_DOS_DOCUMENTOS } from '../constants.js';
import {
  enviarDocumento,
  excluirDocumentoDaBase,
  listarDocumentosDaBase,
  obterDocumento,
  reprocessarDocumento,
} from '../services/documentos.service.js';
import { registrarRotasDeDocumentos } from './documentos.controller.js';

const DOIS = 2;

vi.mock('#core/tenant/feature-flags.js', () => ({ exigirFeature: vi.fn(() => async () => {}) }));

vi.mock('../services/documentos.service.js', () => ({
  encerrarFilaDosDocumentos: vi.fn(),
  enviarDocumento: vi.fn(),
  excluirDocumentoDaBase: vi.fn(),
  listarDocumentosDaBase: vi.fn(),
  obterDocumento: vi.fn(),
  reprocessarDocumento: vi.fn(),
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const USUARIO = '00000000-0000-4000-8000-0000000000a1';
const ID = '00000000-0000-4000-8000-0000000000d1';
const URL = '/atendimento/conhecimento/documentos';
const FRONTEIRA = 'xBORDAx';

/** @param {string} campo @param {string | Buffer} conteudo @param {string} [nome] */
function multipart(campo, conteudo, nome = 'tabela.txt') {
  return Buffer.concat([
    Buffer.from(
      `--${FRONTEIRA}\r\nContent-Disposition: form-data; name="${campo}"; filename="${nome}"\r\nContent-Type: application/octet-stream\r\n\r\n`,
    ),
    Buffer.from(conteudo),
    Buffer.from(`\r\n--${FRONTEIRA}--\r\n`),
  ]);
}

const app = Fastify();

app.decorateRequest('tenantContext', null);

app.addHook('onRequest', async (req) => {
  req.tenantContext = { tenantId: TENANT, userId: USUARIO, role: req.headers['x-papel'] ?? 'DONO' };
});

registerErrorHandlers(app);
registrarRotasDeDocumentos(app);

afterAll(() => app.close());

const enviar = (payload, papel = 'DONO') =>
  app.inject({
    method: 'POST',
    url: URL,
    payload,
    headers: { 'content-type': `multipart/form-data; boundary=${FRONTEIRA}`, 'x-papel': papel },
  });

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(enviarDocumento).mockResolvedValue({ id: ID, estado: 'enviado' });
  vi.mocked(listarDocumentosDaBase).mockResolvedValue({ itens: [], limites: {} });
  vi.mocked(obterDocumento).mockResolvedValue({ id: ID, estado: 'pronto' });
  vi.mocked(excluirDocumentoDaBase).mockResolvedValue({ id: ID });
  vi.mocked(reprocessarDocumento).mockResolvedValue({ id: ID, estado: 'enviado', versao: DOIS });
});

describe('rotas dos documentos da base de conhecimento', () => {
  it('DONO envia: 201, com o arquivo, o nome e o autor', async () => {
    const resposta = await enviar(multipart('arquivo', 'Preços'));

    expect(resposta.statusCode).toBe(HTTP_STATUS.CREATED);
    expect(resposta.json().data).toEqual({ id: ID, estado: 'enviado' });

    const [{ tenantId, usuarioId, arquivo }] = vi.mocked(enviarDocumento).mock.calls[0];

    expect({ tenantId, usuarioId, nome: arquivo.nome }).toEqual({
      tenantId: TENANT,
      usuarioId: USUARIO,
      nome: 'tabela.txt',
    });

    expect(arquivo.buffer.toString()).toBe('Preços');
  });

  it.each([['2026-02-30'], ['31/12/2026']])(
    'validade inválida no envio (%s): 400 sem chegar ao service',
    async (data) => {
      const campo = `--${FRONTEIRA}\r\nContent-Disposition: form-data; name="validoAte"\r\n\r\n${data}\r\n`;
      const resposta = await enviar(Buffer.concat([Buffer.from(campo), multipart('arquivo', 'x')]));

      expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
      expect(resposta.json().error.fields).toHaveProperty('validoAte');
      expect(enviarDocumento).not.toHaveBeenCalled();
    },
  );

  it('a validade do envio chega ao service; sem o campo, é nula', async () => {
    const campo = `--${FRONTEIRA}\r\nContent-Disposition: form-data; name="validoAte"\r\n\r\n2030-12-31\r\n`;

    await enviar(Buffer.concat([Buffer.from(campo), multipart('arquivo', 'x')]));
    await enviar(multipart('arquivo', 'x'));

    expect(vi.mocked(enviarDocumento).mock.calls.map(([envio]) => envio.validoAte)).toEqual([
      '2030-12-31',
      null,
    ]);
  });

  it.each(['OPERADOR', 'BOT'])('%s não usa: 403', async (papel) => {
    expect((await enviar(multipart('arquivo', 'x'), papel)).statusCode).toBe(HTTP_STATUS.FORBIDDEN);

    expect(
      (await app.inject({ method: 'GET', url: URL, headers: { 'x-papel': papel } })).statusCode,
    ).toBe(HTTP_STATUS.FORBIDDEN);

    expect(enviarDocumento).not.toHaveBeenCalled();
  });

  it('sem multipart ou sem o campo arquivo: 400', async () => {
    expect((await app.inject({ method: 'POST', url: URL, payload: { a: 1 } })).statusCode).toBe(
      HTTP_STATUS.BAD_REQUEST,
    );

    expect((await enviar(multipart('outro', 'x'))).statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(enviarDocumento).not.toHaveBeenCalled();
  });

  it('acima de 10 MB: 400 sem chegar ao service', async () => {
    const grande = Buffer.alloc(LIMITES_DOS_DOCUMENTOS.TAMANHO_MAXIMO_BYTES + 1, 'a');
    const resposta = await enviar(multipart('arquivo', grande));

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(resposta.json().error.fields).toHaveProperty('arquivo');
    expect(enviarDocumento).not.toHaveBeenCalled();
  });

  it('lista, estado, exclusão e reprocessamento', async () => {
    expect((await app.inject({ method: 'GET', url: URL })).statusCode).toBe(HTTP_STATUS.OK);

    expect((await app.inject({ method: 'GET', url: `${URL}/${ID}` })).json().data.estado).toBe(
      'pronto',
    );

    expect((await app.inject({ method: 'DELETE', url: `${URL}/${ID}` })).json().data).toEqual({
      id: ID,
    });

    expect(
      (await app.inject({ method: 'POST', url: `${URL}/${ID}/reprocessar` })).json().data.versao,
    ).toBe(DOIS);

    expect(obterDocumento).toHaveBeenCalledWith(TENANT, ID);
    expect(excluirDocumentoDaBase).toHaveBeenCalledWith(TENANT, ID);
    expect(reprocessarDocumento).toHaveBeenCalledWith(TENANT, ID);
  });

  it('id inválido: 400', async () => {
    expect((await app.inject({ method: 'GET', url: `${URL}/x` })).statusCode).toBe(
      HTTP_STATUS.BAD_REQUEST,
    );
  });
});
