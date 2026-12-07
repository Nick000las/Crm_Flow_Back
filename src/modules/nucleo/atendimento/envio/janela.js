/**
 * @file Janela de serviço de 24 h da Meta (S1-A08, INB-11): funções puras. Texto livre (texto,
 * botões, lista, mídia) só vai dentro dela; template (C10) é a exceção.
 */
import { TIPOS_DE_SAIDA } from '#modules/nucleo/atendimento/canais/constants.js';
import { JANELA_DE_SERVICO_MS } from '#modules/nucleo/atendimento/constants.js';

/**
 * Até quando a janela fica aberta: 24 h depois da última mensagem RECEBIDA do cliente.
 *
 * @param {Date | string | null | undefined} ultimaRecebidaEm
 * @returns {Date | null} `null` quando o cliente nunca escreveu (janela nunca abriu)
 */
export function janelaAbertaAte(ultimaRecebidaEm) {
  if (ultimaRecebidaEm === null || ultimaRecebidaEm === undefined) {
    return null;
  }

  const recebida = new Date(ultimaRecebidaEm);

  if (Number.isNaN(recebida.getTime())) {
    return null;
  }

  return new Date(recebida.getTime() + JANELA_DE_SERVICO_MS);
}

/**
 * @param {Date | null} abertaAte  resultado de `janelaAbertaAte`
 * @param {Date} [agora]
 */
export function janelaEstaAberta(abertaAte, agora = new Date()) {
  return abertaAte !== null && abertaAte.getTime() > agora.getTime();
}

/**
 * Só template pode ser enviado com a janela fechada. É o ponto de extensão do C10: quando o
 * fluxo de templates existir, ele já passa por aqui sem mudar a regra.
 *
 * @param {{ tipo?: unknown } | null | undefined} mensagem
 */
export function exigeJanelaAberta(mensagem) {
  return mensagem?.tipo !== TIPOS_DE_SAIDA.TEMPLATE;
}
