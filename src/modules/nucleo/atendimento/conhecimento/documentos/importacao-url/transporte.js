/**
 * @file ADAPTER de rede da importação (S2-C02): resolve o DNS e faz UM pedido GET, sem seguir
 * redirecionamento e sem decodificar o corpo. Conecta direto no IP que o buscador já validou
 * (o nome vai só no cabeçalho `Host` e no SNI do TLS), então um DNS que muda entre a validação
 * e a conexão (DNS rebinding) não tem como redirecionar o pedido.
 */
import { lookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';

import { BUSCA_DA_PAGINA } from './constants.js';

/**
 * @typedef {{ status: number, headers: Record<string, string | string[] | undefined>,
 *   corpo: AsyncIterable<Buffer>, cancelar: () => void }} RespostaDoTransporte
 * @typedef {(pedido: { url: URL, ip: string, signal: AbortSignal }) => Promise<RespostaDoTransporte>} Requisitar
 * @typedef {(host: string) => Promise<{ address: string, family: number }[]>} Resolver
 */

/** @type {Resolver} */
export async function resolverDns(host) {
  return lookup(host, { all: true, verbatim: true });
}

/** @type {Requisitar} */
export function requisitarHttp({ url, ip, signal }) {
  const hostname = url.hostname.replace(/^\[|\]$/gu, '');
  const seguro = url.protocol === 'https:';
  const modulo = seguro ? https : http;
  const porta = url.port ? Number(url.port) : BUSCA_DA_PAGINA.PORTAS[seguro ? 'https' : 'http'];

  return new Promise((resolver, rejeitar) => {
    const pedido = modulo.request(
      {
        host: ip,
        port: porta,
        path: `${url.pathname}${url.search}`,
        method: 'GET',
        agent: false,
        signal,
        ...(seguro && isIP(hostname) === 0 ? { servername: hostname } : {}),
        headers: {
          Host: url.host,
          'User-Agent': BUSCA_DA_PAGINA.USER_AGENT,
          Accept: 'text/html, text/plain;q=0.9',
          'Accept-Encoding': 'identity',
          Connection: 'close',
        },
      },
      (resposta) =>
        resolver({
          status: resposta.statusCode ?? 0,
          headers: resposta.headers,
          corpo: resposta,
          cancelar: () => resposta.destroy(),
        }),
    );

    pedido.on('error', rejeitar);
    pedido.end();
  });
}
