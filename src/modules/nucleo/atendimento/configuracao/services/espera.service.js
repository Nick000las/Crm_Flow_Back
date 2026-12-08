/**
 * @file Regra da espera para juntar as mensagens picadas (S1-C02, ENT-03): leitura com padrão e
 * cache curto (cada mensagem recebida a consulta), gravação e invalidação do cache.
 * @layer service
 */
import { cacheDel, lerComCache } from '#core/cache/cache.js';
import { TIME_UNITS } from '#shared/constants/index.js';

import { gravarEsperaParaAgrupar, lerEsperaParaAgrupar } from '../adapters/espera.repository.js';
import { ESPERA_PARA_AGRUPAR } from '../constants.js';

const { PADRAO_SEGUNDOS, MINIMO_SEGUNDOS, MAXIMO_SEGUNDOS, CACHE_SEGUNDOS, PREFIXO_DO_CACHE } =
  ESPERA_PARA_AGRUPAR;

/** @param {string} tenantId */
const chaveDoCache = (tenantId) => `${PREFIXO_DO_CACHE}${tenantId}`;

/**
 * Valor gravado dentro dos limites; fora deles (ou sem linha), o padrão.
 *
 * @param {unknown} segundos
 */
function dentroDosLimites(segundos) {
  return Number.isInteger(segundos) &&
    /** @type {number} */ (segundos) >= MINIMO_SEGUNDOS &&
    /** @type {number} */ (segundos) <= MAXIMO_SEGUNDOS
    ? /** @type {number} */ (segundos)
    : PADRAO_SEGUNDOS;
}

/** @param {number} segundos */
function resposta(segundos) {
  return {
    segundos,
    padrao: PADRAO_SEGUNDOS,
    minimo: MINIMO_SEGUNDOS,
    maximo: MAXIMO_SEGUNDOS,
  };
}

/**
 * `GET`: a espera do tenant e os limites, para a tela.
 *
 * @param {string} tenantId
 */
export async function obterEspera(tenantId) {
  return resposta(dentroDosLimites(await lerEsperaParaAgrupar(tenantId)));
}

/**
 * `PUT`: só o DONO (o controller confere o papel); os limites vêm do schema. Depois da gravação
 * o cache é apagado: a próxima mensagem já espera o valor novo.
 *
 * @param {string} tenantId
 * @param {{ segundos: number, usuarioId: string }} dados
 */
export async function definirEspera(tenantId, dados) {
  await gravarEsperaParaAgrupar(tenantId, dados);

  try {
    await cacheDel(chaveDoCache(tenantId));
  } catch {
    // o TTL curto cobre
  }

  return obterEspera(tenantId);
}

/**
 * A espera da fila do bot, em milissegundos. Nunca lança: banco ou cache fora vira o padrão
 * (a mensagem nunca deixa de ser respondida por isso).
 *
 * @param {string} tenantId
 * @returns {Promise<number>}
 */
export async function esperaParaAgruparMs(tenantId) {
  try {
    const segundos = await lerComCache(chaveDoCache(tenantId), CACHE_SEGUNDOS, () =>
      lerEsperaParaAgrupar(tenantId),
    );

    return dentroDosLimites(segundos) * TIME_UNITS.MILLISECONDS_PER_SECOND;
  } catch {
    return PADRAO_SEGUNDOS * TIME_UNITS.MILLISECONDS_PER_SECOND;
  }
}
