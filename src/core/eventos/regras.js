/**
 * @file Regras puras de cursor, lote, filtragem e backoff do consumo de eventos.
 */
import { Buffer } from 'node:buffer';

import {
  CODIGO_ERRO_DESCONHECIDO,
  CONSUMO_DE_EVENTOS,
  CURINGA_DE_TIPO,
  SEQ_ZERADO,
} from './constants.js';

/**
 * Regras puras do consumo de eventos: sem banco, para testar sem mock.
 *
 * `txid` (xid8) e `seq` (bigint) trafegam como texto.
 *
 * @typedef {{ txid: string, seq: string }} Posicao
 */

/**
 * `deal.*` casa todo tipo que começa com `deal.`; o resto casa pelo nome exato.
 *
 * @param {readonly string[]} padroes
 * @param {string} tipo
 */
export function casaTipo(padroes, tipo) {
  return padroes.some((padrao) =>
    padrao.endsWith(CURINGA_DE_TIPO)
      ? tipo.startsWith(padrao.slice(0, -CURINGA_DE_TIPO.length))
      : tipo === padrao,
  );
}

/**
 * Segundos até a próxima tentativa depois da n-ésima falha seguida.
 *
 * @param {number} tentativas  falhas seguidas, contando a de agora (>= 1)
 */
export function esperaDaTentativa(tentativas) {
  const { ESPERA_BASE_SEGUNDOS, ESPERA_FATOR, ESPERA_TETO_SEGUNDOS } = CONSUMO_DE_EVENTOS;
  const expoente = Math.max(0, tentativas - 1);

  return Math.min(ESPERA_BASE_SEGUNDOS * ESPERA_FATOR ** expoente, ESPERA_TETO_SEGUNDOS);
}

/**
 * Só o código: `erro.code` do `AppError` quando houver, senão `erro.name`.
 * Nunca a mensagem, que pode carregar dado pessoal.
 *
 * @param {unknown} erro
 */
export function codigoDoErro(erro) {
  const { code, name } = /** @type {{ code?: unknown, name?: unknown }} */ (erro ?? {});
  const codigo = (typeof code === 'string' && code) || (typeof name === 'string' && name) || null;

  return (codigo ?? CODIGO_ERRO_DESCONHECIDO).slice(0, CONSUMO_DE_EVENTOS.MAX_CODIGO_ERRO);
}

/**
 * "Tudo antes deste txid já foi visto": nenhum evento tem o id zerado.
 *
 * @param {string} txid
 * @returns {Posicao}
 */
export function posicaoAntesDe(txid) {
  return { txid, seq: SEQ_ZERADO };
}

/**
 * Token opaco de `reservarLote`: consumidor, tenant, posição final lida e a
 * reserva que ele confirma.
 *
 * @param {{ consumidor: string, tenantId: string, posicao: Posicao, reserva: string }} dados
 */
export function codificarToken({ consumidor, tenantId, posicao, reserva }) {
  const json = JSON.stringify({
    c: consumidor,
    t: tenantId,
    x: posicao.txid,
    s: posicao.seq,
    r: reserva,
  });

  return Buffer.from(json).toString('base64url');
}

/**
 * @param {string} token
 * @returns {{ consumidor: string, tenantId: string, posicao: Posicao, reserva: string }}
 */
export function decodificarToken(token) {
  let dados;

  try {
    dados = JSON.parse(Buffer.from(String(token), 'base64url').toString('utf8'));
  } catch {
    dados = null;
  }

  const campos = ['c', 't', 'x', 's', 'r'];

  if (!dados || campos.some((campo) => typeof dados[campo] !== 'string')) {
    throw new Error('Token de lote de eventos inválido.');
  }

  return {
    consumidor: dados.c,
    tenantId: dados.t,
    posicao: { txid: dados.x, seq: dados.s },
    reserva: dados.r,
  };
}

/**
 * Posição de um evento lido da fonte.
 *
 * @param {{ txid: string, seq: string }} evento
 * @returns {Posicao}
 */
export function posicaoDe(evento) {
  return { txid: evento.txid, seq: evento.seq };
}

/**
 * O handler recebe o `EventoCRM` do contrato, sem a posição interna.
 *
 * @template {{ txid: string, seq: string }} T
 * @param {T} evento
 * @returns {Omit<T, 'txid' | 'seq'>}
 */
export function semPosicao(evento) {
  // eslint-disable-next-line no-unused-vars
  const { txid, seq, ...resto } = evento;

  return resto;
}
