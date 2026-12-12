/**
 * @file Validação e normalização da URL pedida (e de cada redirecionamento) na importação de
 * página (S2-C02), antes de qualquer rede. Funções puras. Lança `ErroDeImportacao`.
 */
import { isIP } from 'node:net';

import { BUSCA_DA_PAGINA, LIMITES_DA_IMPORTACAO, MOTIVOS_DA_IMPORTACAO } from './constants.js';
import { ErroDeImportacao } from './erro.js';
import { ipPublico } from './ip.js';

const ESQUEMA = /^[a-z][a-z0-9+.-]*:/iu;
const HOST_COM_PORTA = /^[^/:?#]+:\d+(?:[/?#]|$)/u;
const CARACTERE_PROIBIDO = /[\s\p{Cc}]/u;
const SUFIXOS_INTERNOS = ['.localhost', '.local', '.internal', '.localdomain', '.lan', '.home'];
const PORTAS_ACEITAS = new Set(Object.values(BUSCA_DA_PAGINA.PORTAS));

/** @param {string} hostname  sem colchetes */
const ehIp = (hostname) => isIP(hostname) !== 0;

/** O nome do host é de rede interna (sem ponto, `localhost`, sufixos internos)? */
function hostInterno(hostname) {
  const nome = hostname.replace(/\.$/u, '').toLowerCase();

  return (
    !nome.includes('.') || nome === 'localhost' || SUFIXOS_INTERNOS.some((s) => nome.endsWith(s))
  );
}

/**
 * Valida a URL e devolve o objeto `URL` normalizado (sem fragmento). Sem esquema, assume
 * `https://`. Recusa: esquema fora de http/https, credenciais, porta fora de 80/443, IP
 * literal não público e nome de host interno.
 *
 * @param {unknown} entrada
 * @returns {URL}
 */
export function validarUrl(entrada) {
  if (typeof entrada !== 'string') {
    throw new ErroDeImportacao(MOTIVOS_DA_IMPORTACAO.URL_INVALIDA);
  }

  let texto = entrada.trim();

  if (
    texto.length === 0 ||
    texto.length > LIMITES_DA_IMPORTACAO.URL_MAXIMA ||
    CARACTERE_PROIBIDO.test(texto)
  ) {
    throw new ErroDeImportacao(MOTIVOS_DA_IMPORTACAO.URL_INVALIDA);
  }

  if (!ESQUEMA.test(texto) || HOST_COM_PORTA.test(texto)) {
    texto = `https://${texto.replace(/^\/+/u, '')}`;
  }

  let url;

  try {
    url = new URL(texto);
  } catch {
    throw new ErroDeImportacao(MOTIVOS_DA_IMPORTACAO.URL_INVALIDA);
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ErroDeImportacao(MOTIVOS_DA_IMPORTACAO.PROTOCOLO_NAO_ACEITO);
  }

  if (url.username || url.password) {
    throw new ErroDeImportacao(MOTIVOS_DA_IMPORTACAO.CREDENCIAIS_NA_URL);
  }

  if (url.port && !PORTAS_ACEITAS.has(Number(url.port))) {
    throw new ErroDeImportacao(MOTIVOS_DA_IMPORTACAO.PORTA_NAO_ACEITA);
  }

  const hostname = url.hostname.replace(/^\[|\]$/gu, '');

  if (!hostname) {
    throw new ErroDeImportacao(MOTIVOS_DA_IMPORTACAO.URL_INVALIDA);
  }

  if (ehIp(hostname) ? !ipPublico(hostname) : hostInterno(hostname)) {
    throw new ErroDeImportacao(MOTIVOS_DA_IMPORTACAO.ENDERECO_PRIVADO);
  }

  url.hash = '';

  return url;
}

/** O host é um IP literal (a rede não precisa de DNS)? @param {URL} url */
export const hostEhIp = (url) => ehIp(url.hostname.replace(/^\[|\]$/gu, ''));

/** @param {URL} url */
export const hostSemColchetes = (url) => url.hostname.replace(/^\[|\]$/gu, '');
