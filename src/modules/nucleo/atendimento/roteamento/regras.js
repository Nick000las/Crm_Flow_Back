/**
 * @file Regras puras do roteamento (S3-C01 a S3-C03): quem está disponível agora, o limite que
 * vale para cada atendente, a escolha justa dentro da fila e a decisão entre o responsável da
 * carteira e a fila. Nada aqui lê ou grava: o service passa os fatos já lidos dentro da trava.
 */
import { MOTIVOS_DO_ROTEAMENTO } from './constants.js';

/**
 * @typedef {object} Candidato
 * @property {string} usuarioId
 * @property {boolean} disponivel  a marca manual do atendente (sem marca: disponível)
 * @property {number | null} limite  o limite próprio (`null` = segue o padrão)
 * @property {number} abertas  conversas não resolvidas com ele agora
 * @property {Date | string | null} [ultimaAtribuicaoEm]
 * @property {boolean} [membro]  é da fila da conversa
 */

/**
 * O limite que vale para o atendente: o próprio ou o padrão do tenant; `null` = sem limite.
 *
 * @param {{ limite: number | null }} atendente
 * @param {number | null} limitePadrao
 * @returns {number | null}
 */
export function limiteEfetivo(atendente, limitePadrao) {
  return atendente.limite ?? limitePadrao ?? null;
}

/**
 * Cabe mais uma conversa?
 *
 * @param {{ abertas: number }} atendente
 * @param {number | null} limite
 */
export function temVaga(atendente, limite) {
  return limite === null || atendente.abertas < limite;
}

/**
 * Disponível agora: marcou disponível E está dentro do horário de atendimento da empresa (fora
 * dele, todos contam como ausentes). Sem detecção por inatividade (decisão do S3-C01).
 *
 * @param {{ disponivel: boolean }} atendente
 * @param {boolean} dentroDoHorario
 */
export function disponivelAgora(atendente, dentroDoHorario) {
  return dentroDoHorario && atendente.disponivel === true;
}

/** @param {Date | string | null | undefined} valor */
const instante = (valor) => (valor ? new Date(valor).getTime() : Number.NEGATIVE_INFINITY);

/**
 * Pode receber pelo roteamento agora: disponível e com vaga.
 *
 * @param {Candidato} candidato
 * @param {{ dentroDoHorario: boolean, limitePadrao: number | null }} contexto
 */
export function podeReceber(candidato, { dentroDoHorario, limitePadrao }) {
  return (
    disponivelAgora(candidato, dentroDoHorario) &&
    temVaga(candidato, limiteEfetivo(candidato, limitePadrao))
  );
}

/**
 * A escolha justa entre os que podem receber: o de MENOS conversas abertas; empate, quem recebeu
 * pelo roteamento há mais tempo (nunca recebeu vem primeiro); empate, o menor id (determinístico).
 *
 * @param {Candidato[]} candidatos
 * @param {{ dentroDoHorario: boolean, limitePadrao: number | null }} contexto
 * @returns {Candidato | null}
 */
export function escolherNaFila(candidatos, contexto) {
  const aptos = candidatos.filter((candidato) => podeReceber(candidato, contexto));

  aptos.sort(
    (a, b) =>
      a.abertas - b.abertas ||
      instante(a.ultimaAtribuicaoEm) - instante(b.ultimaAtribuicaoEm) ||
      (a.usuarioId < b.usuarioId ? -1 : a.usuarioId > b.usuarioId ? 1 : 0),
  );

  return aptos[0] ?? null;
}

/**
 * Para quem vai a conversa (TRA-08): o responsável da carteira, se ele pode receber agora; senão
 * a escolha justa entre os MEMBROS da fila; ninguém apto, fica na fila sem dono.
 *
 * @param {{
 *   carteiraId: string | null,
 *   candidatos: Candidato[],
 *   dentroDoHorario: boolean,
 *   limitePadrao: number | null,
 * }} fatos
 * @returns {{ usuarioId: string | null, motivo: string }}
 */
export function decidirDestino({ carteiraId, candidatos, dentroDoHorario, limitePadrao }) {
  const contexto = { dentroDoHorario, limitePadrao };
  const carteira = carteiraId
    ? candidatos.find((candidato) => candidato.usuarioId === carteiraId)
    : null;

  if (carteira && podeReceber(carteira, contexto)) {
    return { usuarioId: carteira.usuarioId, motivo: MOTIVOS_DO_ROTEAMENTO.CARTEIRA };
  }

  const escolhido = escolherNaFila(
    candidatos.filter((candidato) => candidato.membro !== false),
    contexto,
  );

  return escolhido
    ? { usuarioId: escolhido.usuarioId, motivo: MOTIVOS_DO_ROTEAMENTO.FILA }
    : { usuarioId: null, motivo: MOTIVOS_DO_ROTEAMENTO.SEM_DISPONIVEL };
}
