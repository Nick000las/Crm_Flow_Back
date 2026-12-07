/**
 * @file Testes de rota do upload de mídia do atendente (INB-09): papel, multipart e delegação.
 */
import { Buffer } from 'node:buffer';

import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { erroDeValidacao } from '#core/errors/app-error.js';
import { registerErrorHandlers } from '#core/errors/error-handler.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { registrarEnvio } from '../registro.js';
import { subirArquivoDoAtendente } from '../services/upload.service.js';

vi.mock('#core/tenant/feature-flags.js', () => ({
  exigirFeature: vi.fn(() => async () => {}),
}));

vi.mock('../services/envio.service.js', () => ({ enviarMensagem: vi.fn() }));
vi.mock('../services/upload.service.js', () => ({ subirArquivoDoAtendente: vi.fn() }));

const TENANT = '00000000-0000-4000-8000-000000000001';
const USUARIO = '00000000-0000-4000-8000-0000000000a1';
const CONVERSA = '00000000-0000-4000-8000-0000000000c2';
const URL = `/atendimento/conversas/${CONVERSA}/arquivos`;
const FRONTEIRA = 'xBORDAx';

/** @param {Array<{ campo: string, nome?: string, tipo?: string, conteudo: string }>} partes */
function multipart(partes) {
  const corpo = partes
    .map(
      ({ campo, nome, tipo, conteudo }) =>
        `--${FRONTEIRA}\r\nContent-Disposition: form-data; name="${campo}"${nome ? `; filename="${nome}"` : ''}\r\n${tipo ? `Content-Type: ${tipo}\r\n` : ''}\r\n${conteudo}\r\n`,
    )
    .join('');

  return Buffer.from(`${corpo}--${FRONTEIRA}--\r\n`);
}

let app;

beforeEach(async () => {
  vi.clearAllMocks();
  subirArquivoDoAtendente.mockResolvedValue({ arquivoId: 'x', midia: 'imagem' });

  if (app) {
    await app.close();
  }

  app = Fastify();
  app.decorateRequest('tenantContext', null);

  app.addHook('onRequest', async (req) => {
    req.tenantContext = {
      tenantId: TENANT,
      userId: USUARIO,
      role: req.headers['x-papel'] ?? 'OPERADOR',
    };
  });

  registerErrorHandlers(app);
  registrarEnvio(app);
  await app.ready();
});

const subir = (payload, headers = {}, url = URL) =>
  app.inject({
    method: 'POST',
    url,
    payload,
    headers: { 'content-type': `multipart/form-data; boundary=${FRONTEIRA}`, ...headers },
  });

const ARQUIVO = [{ campo: 'arquivo', nome: 'a.png', tipo: 'image/png', conteudo: 'PNGDATA' }];

describe('POST /atendimento/conversas/:conversaId/arquivos', () => {
  it.each(['OPERADOR', 'DONO'])('%s sobe: 201 com o arquivoId', async (papel) => {
    const resposta = await subir(multipart(ARQUIVO), { 'x-papel': papel });

    expect(resposta.statusCode).toBe(HTTP_STATUS.CREATED);
    expect(resposta.json().data).toEqual({ arquivoId: 'x', midia: 'imagem' });

    const chamada = subirArquivoDoAtendente.mock.calls[0][0];

    expect(chamada).toMatchObject({
      tenantId: TENANT,
      conversaId: CONVERSA,
      leitor: { usuarioId: USUARIO, papel },
      arquivo: { mime: 'image/png', nome: 'a.png' },
    });

    expect(Buffer.from(chamada.arquivo.buffer).toString()).toBe('PNGDATA');
  });

  it.each(['MASTER', 'BOT'])('%s não sobe: 403', async (papel) => {
    const resposta = await subir(multipart(ARQUIVO), { 'x-papel': papel });

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(subirArquivoDoAtendente).not.toHaveBeenCalled();
  });

  it('sem multipart: 400 no campo arquivo', async () => {
    const resposta = await app.inject({ method: 'POST', url: URL, payload: { a: 1 } });

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(resposta.json().error.fields).toHaveProperty('arquivo');
  });

  it('multipart sem o campo arquivo: 400', async () => {
    const resposta = await subir(multipart([{ campo: 'outro', conteudo: 'x' }]));

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(subirArquivoDoAtendente).not.toHaveBeenCalled();
  });

  it('conversa inválida: 400', async () => {
    const resposta = await subir(multipart(ARQUIVO), {}, '/atendimento/conversas/x/arquivos');

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
  });

  it('erro de validação do serviço chega com o campo', async () => {
    subirArquivoDoAtendente.mockRejectedValue(erroDeValidacao('mime', 'Tipo não aceito'));

    const resposta = await subir(multipart(ARQUIVO));

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(resposta.json().error.fields.mime).toBeDefined();
  });
});
