/**
 * @file O provedor do Google INJETÁVEL (S2-B04) e a configuração pelo ambiente. O padrão é o
 * provedor real (`fetch`); os testes trocam por um fake sem rede com `definirProvedorDoGoogle`.
 * Sem `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` e uma `GOOGLE_TOKEN_KEY`
 * válida, a integração está DESLIGADA e `configuracaoDoGoogle` devolve `null`.
 */
import { chaveDoAmbiente } from '#core/crypto/cifra.js';

import { provedorGoogleReal } from './adapters/google-calendar.provider.js';
import { VARIAVEIS_DO_GOOGLE } from './constants.js';

/** @typedef {import('./adapters/google-calendar.provider.js').ProvedorDoGoogle} ProvedorDoGoogle */
/** @typedef {import('./adapters/google-calendar.provider.js').ConfiguracaoDoGoogle} Configuracao */

/** @type {ProvedorDoGoogle} */
let provedorAtual = provedorGoogleReal;

/** O provedor em uso (o real, salvo em teste). */
export function obterProvedorDoGoogle() {
  return provedorAtual;
}

/**
 * Troca o provedor (teste). `null` volta ao real.
 *
 * @param {ProvedorDoGoogle | null} provedor
 */
export function definirProvedorDoGoogle(provedor) {
  provedorAtual = provedor ?? provedorGoogleReal;
}

/** @param {string | undefined} valor */
const preenchido = (valor) => typeof valor === 'string' && valor.trim().length > 0;

/**
 * As credenciais do OAuth, lidas a cada uso (trocar o `.env` e reiniciar basta), ou `null` se a
 * integração não está configurada neste ambiente.
 *
 * @param {NodeJS.ProcessEnv} [ambiente]
 * @returns {Configuracao | null}
 */
export function configuracaoDoGoogle(ambiente = process.env) {
  const clientId = ambiente[VARIAVEIS_DO_GOOGLE.CLIENT_ID];
  const clientSecret = ambiente[VARIAVEIS_DO_GOOGLE.CLIENT_SECRET];
  const redirectUri = ambiente[VARIAVEIS_DO_GOOGLE.REDIRECT_URI];

  if (!preenchido(clientId) || !preenchido(clientSecret) || !preenchido(redirectUri)) {
    return null;
  }

  if (!chaveDoAmbiente(VARIAVEIS_DO_GOOGLE.CHAVE, ambiente)) {
    return null;
  }

  return {
    clientId: /** @type {string} */ (clientId).trim(),
    clientSecret: /** @type {string} */ (clientSecret).trim(),
    redirectUri: /** @type {string} */ (redirectUri).trim(),
  };
}
