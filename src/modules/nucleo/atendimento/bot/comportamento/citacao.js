/**
 * @file Resposta citada (S2-G09, ENT-13): função pura que escolhe qual mensagem do cliente a
 * resposta do bot cita (o campo de contexto da Meta). Só cita quando ajuda: o cliente mandou
 * várias mensagens seguidas e uma delas é uma pergunta; cita a pergunta mais recente.
 */
import { CITACAO } from './constants.js';

/**
 * @typedef {{ id?: string, direcao: string, texto: string | null }} MensagemParaCitar
 */

/** @param {string | null} texto */
const ehPergunta = (texto) => typeof texto === 'string' && texto.includes('?');

/**
 * A mensagem do cliente que a resposta deve citar, ou `null` (resposta sem citação).
 *
 * - Só as mensagens do cliente depois da última do bot (a rajada que esta rodada responde).
 * - Menos de `CITACAO.MIN_SEGUIDAS` com texto: não cita (a resposta já é claramente a ela).
 * - Entre elas, a pergunta mais recente (tem "?"). Sem pergunta: não cita.
 *
 * @param {MensagemParaCitar[]} historico  da mais antiga para a mais nova
 * @returns {MensagemParaCitar | null}
 */
export function mensagemParaCitar(historico) {
  if (!Array.isArray(historico)) {
    return null;
  }

  /** @type {MensagemParaCitar[]} */
  const seguidas = [];

  for (let i = historico.length - 1; i >= 0; i -= 1) {
    const mensagem = historico[i];

    if (mensagem.direcao !== 'entrada') {
      break;
    }

    if (mensagem.texto?.trim()) {
      seguidas.unshift(mensagem);
    }
  }

  if (seguidas.length < CITACAO.MIN_SEGUIDAS) {
    return null;
  }

  return seguidas.findLast((mensagem) => ehPergunta(mensagem.texto)) ?? null;
}
