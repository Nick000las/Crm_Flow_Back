/**
 * @file Regras puras do bot na conversa (S1-D07): humano na conversa (TRA-07), que cala o bot
 * na rodada, e o estado que a tela mostra (calado por quê, devolver e pausar).
 */
import { MODOS_DA_IA, STATUS_DA_CONVERSA } from '#modules/nucleo/atendimento/constants.js';

import { MOTIVOS_DO_BOT_CALADO } from './bot-na-conversa.constants.js';
import { DECISOES_DO_BOT } from './constants.js';

/**
 * Humano na conversa (TRA-07): o bot fica calado se, depois da última devolução ao bot
 * (S1-D07), uma pessoa respondeu (`ultimaSaidaManual`) ou a conversa transbordou e ainda aguarda
 * humano (`transbordoPendente`). Só devolver ao bot desfaz.
 *
 * Situação sem `transbordoPendente` (o simulador e leituras antigas): vale a última rodada ter
 * transbordado, que é o lado conservador.
 *
 * @param {{ ultimaSaidaManual: boolean, ultimaDecisao: string | null,
 *   transbordoPendente?: boolean }} situacao
 * @returns {boolean}
 */
export function humanoNaConversa(situacao) {
  if (situacao.ultimaSaidaManual) {
    return true;
  }

  if (typeof situacao.transbordoPendente === 'boolean') {
    return situacao.transbordoPendente;
  }

  return situacao.ultimaDecisao === DECISOES_DO_BOT.TRANSBORDAR;
}

/**
 * @typedef {object} SinaisDoBot  o que o repository lê da conversa
 * @property {string} status
 * @property {string} modoIa  o modo em vigor (pausa vencida já volta ao modo de antes)
 * @property {Date | null} pausadoAte  prazo da pausa ainda em vigor
 * @property {boolean} pausadoPorLoop
 * @property {boolean} aguardandoHumano
 * @property {boolean} humanoNaConversa
 */

/**
 * Por que o bot está calado na conversa; `null` se ele pode responder (com o bot ligado, a
 * flag e a janela, que a rodada confere à parte).
 *
 * @param {SinaisDoBot} sinais
 * @returns {string | null}  `MOTIVOS_DO_BOT_CALADO`
 */
export function motivoDoBotCalado(sinais) {
  if (sinais.status === STATUS_DA_CONVERSA.RESOLVIDA) {
    return MOTIVOS_DO_BOT_CALADO.CONVERSA_RESOLVIDA;
  }

  if (sinais.modoIa === MODOS_DA_IA.DESATIVADO) {
    return sinais.pausadoAte ? MOTIVOS_DO_BOT_CALADO.PAUSADO : MOTIVOS_DO_BOT_CALADO.DESATIVADO;
  }

  if (sinais.pausadoPorLoop) {
    return MOTIVOS_DO_BOT_CALADO.PAUSADO_POR_LOOP;
  }

  if (sinais.aguardandoHumano) {
    return MOTIVOS_DO_BOT_CALADO.AGUARDANDO_HUMANO;
  }

  return sinais.humanoNaConversa ? MOTIVOS_DO_BOT_CALADO.HUMANO_NA_CONVERSA : null;
}

/** Calado por algo que "Devolver ao bot" desfaz. */
const DEVOLVER_DESFAZ = Object.freeze([
  MOTIVOS_DO_BOT_CALADO.PAUSADO,
  MOTIVOS_DO_BOT_CALADO.PAUSADO_POR_LOOP,
  MOTIVOS_DO_BOT_CALADO.AGUARDANDO_HUMANO,
  MOTIVOS_DO_BOT_CALADO.HUMANO_NA_CONVERSA,
]);

/**
 * O que a tela pode fazer: devolver (calado por pausa, loop, transbordo ou humano) e pausar
 * (conversa não resolvida com o bot em `shadow` ou `autopilot`; pausada de novo troca o prazo).
 *
 * @param {SinaisDoBot} sinais
 * @param {string | null} motivo
 */
export function acoesDoBot(sinais, motivo) {
  const aberta = sinais.status !== STATUS_DA_CONVERSA.RESOLVIDA;

  return {
    podeDevolver: aberta && motivo !== null && DEVOLVER_DESFAZ.includes(motivo),
    podePausar: aberta && (sinais.modoIa !== MODOS_DA_IA.DESATIVADO || sinais.pausadoAte !== null),
  };
}
