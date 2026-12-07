/**
 * @file Funções puras sobre o que o cliente manda (S1-C03, ENT-01, 08, 12): a orientação do
 * prompt (português informal, figurinha e intenção) e a leitura da intenção na resposta do
 * modelo.
 */
import { INTENCOES_DO_CLIENTE } from './constants.js';

const VALORES = Object.values(INTENCOES_DO_CLIENTE);

/** Linhas acrescentadas à mensagem de sistema, depois do formato da resposta. */
export const ORIENTACAO_DE_ENTRADA = Object.freeze([
  '',
  'Como ler o cliente:',
  '- Ele escreve em português informal: abreviações ("vc", "qto", "tb", "blz", "pq"), gírias,',
  '  erros de digitação e falta de acento e pontuação. Entenda pelo contexto, não corrija o',
  '  cliente e não transborde só por isso; se continuar ambíguo, use "perguntar".',
  '- Ele pode dividir o assunto em várias mensagens seguidas: responda todas numa só.',
  '- "[figurinha]" é uma figurinha sem texto: não comente e não adivinhe o que ela mostra;',
  '  responda ao que foi escrito.',
  '',
  'No mesmo objeto JSON, inclua o campo "intencao" com a intenção atual do cliente, usando',
  `exatamente um destes valores: ${VALORES.map((valor) => `"${valor}"`).join(', ')}.`,
]);

/**
 * A intenção da resposta do modelo, já validada como decisão. Ausente, desconhecida ou
 * ilegível: `outro`. Nunca devolve texto livre do modelo.
 *
 * @param {string} texto  o JSON do modelo, com ou sem cerca de código
 * @returns {string}
 */
export function lerIntencao(texto) {
  try {
    const { intencao } = JSON.parse(texto.trim().replace(/^```(?:json)?|```$/giu, ''));
    const lida = typeof intencao === 'string' ? intencao.trim().toLowerCase() : '';

    return VALORES.includes(lida) ? lida : INTENCOES_DO_CLIENTE.OUTRO;
  } catch {
    return INTENCOES_DO_CLIENTE.OUTRO;
  }
}
