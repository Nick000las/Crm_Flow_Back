/**
 * @file Variáveis do texto da resposta rápida (S2-G03): acha e valida `{{nome}}` e
 * `{{nome|fallback}}`. A troca pelos dados do contato é da tela (o texto vai ao cliente só depois
 * que a pessoa revisa e envia).
 */
import { MENSAGENS_DAS_RESPOSTAS_RAPIDAS, VARIAVEIS_DA_RESPOSTA } from './constants.js';

const TOKEN = /\{\{\s*([a-zA-Z_]*)\s*(?:\|([^{}]*))?\}\}/g;

/**
 * Valida as variáveis do texto. Devolve a mensagem do primeiro problema ou `null` se está certo.
 *
 * @param {string} texto
 * @returns {string | null}
 */
export function problemaNasVariaveis(texto) {
  for (const [, nome] of texto.matchAll(TOKEN)) {
    if (!VARIAVEIS_DA_RESPOSTA.includes(nome)) {
      return MENSAGENS_DAS_RESPOSTAS_RAPIDAS.variavelDesconhecida(nome);
    }
  }

  // Sobrou `{{` ou `}}` fora de uma variável válida: chave aberta, fechada demais, etc.
  const restante = texto.replace(TOKEN, '');

  return restante.includes('{{') || restante.includes('}}')
    ? MENSAGENS_DAS_RESPOSTAS_RAPIDAS.VARIAVEL_MAL_FORMADA
    : null;
}
