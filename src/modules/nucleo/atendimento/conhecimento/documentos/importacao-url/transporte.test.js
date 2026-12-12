import { Buffer } from 'node:buffer';
import http from 'node:http';
import { setTimeout } from 'node:timers';

import { afterEach, describe, expect, it } from 'vitest';

import { BUSCA_DA_PAGINA } from './constants.js';
import { requisitarHttp } from './transporte.js';

const STATUS_OK = 200;
const STATUS_REDIRECIONAMENTO = 302;
const ABORTAR_EM_MS = 20;

/**
 * O transporte real contra um servidor local (só loopback da máquina de teste; a proteção
 * contra IP privado vive no buscador, que decide o IP antes de chamar o transporte).
 */
let servidor;

afterEach(() => new Promise((resolver) => (servidor ? servidor.close(resolver) : resolver())));

/** @param {http.RequestListener} ouvinte */
async function subir(ouvinte) {
  servidor = http.createServer(ouvinte);
  await new Promise((resolver) => servidor.listen(0, '127.0.0.1', resolver));

  return servidor.address().port;
}

describe('requisitarHttp', () => {
  it('conecta no IP dado, manda o Host do nome, o User-Agent e Accept-Encoding: identity', async () => {
    let recebido;
    const porta = await subir((req, res) => {
      recebido = req.headers;
      res.setHeader('content-type', 'text/html');
      res.end('<p>oi</p>');
    });
    const url = new URL(`http://pagina.exemplo.com.br/ola?x=1`);

    // A porta não padrão só existe no teste: o transporte usa a que a URL traz.
    url.port = String(porta);

    const resposta = await requisitarHttp({
      url,
      ip: '127.0.0.1',
      signal: new globalThis.AbortController().signal,
    });
    const partes = [];

    for await (const parte of resposta.corpo) {
      partes.push(parte);
    }

    expect(resposta.status).toBe(STATUS_OK);
    expect(Buffer.concat(partes).toString()).toBe('<p>oi</p>');
    expect(recebido.host).toBe(`pagina.exemplo.com.br:${porta}`);
    expect(recebido['user-agent']).toBe(BUSCA_DA_PAGINA.USER_AGENT);
    expect(recebido['accept-encoding']).toBe('identity');
  });

  it('não segue redirecionamento: devolve o 302 e o Location', async () => {
    const porta = await subir((req, res) => {
      res.statusCode = STATUS_REDIRECIONAMENTO;
      res.setHeader('location', 'http://169.254.169.254/');
      res.end();
    });
    const url = new URL('http://pagina.exemplo.com.br/');

    url.port = String(porta);

    const resposta = await requisitarHttp({
      url,
      ip: '127.0.0.1',
      signal: new globalThis.AbortController().signal,
    });

    expect(resposta.status).toBe(STATUS_REDIRECIONAMENTO);
    expect(resposta.headers.location).toBe('http://169.254.169.254/');
    resposta.cancelar();
  });

  it('o sinal aborta um pedido pendurado', async () => {
    const porta = await subir(() => {});
    const url = new URL('http://pagina.exemplo.com.br/');

    url.port = String(porta);

    const controle = new globalThis.AbortController();
    const pedido = requisitarHttp({ url, ip: '127.0.0.1', signal: controle.signal });

    setTimeout(() => controle.abort(), ABORTAR_EM_MS);

    await expect(pedido).rejects.toThrow();
  });
});
