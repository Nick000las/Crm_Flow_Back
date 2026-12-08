/**
 * @file Montagem do resumo da conversa para a ficha (S1-B10): o pedido ao modelo, a leitura da
 * resposta e a alternativa sem IA. Funções puras. Tudo passa pelo mascaramento do C11 (na ida e
 * na volta); a fala do cliente vai delimitada.
 */
import { mascararDadosSensiveis } from '../bot/protecao/mascarar.js';
import { delimitarDoCliente } from '../bot/protecao/prompt.js';
import { DIRECOES_DA_MENSAGEM } from '../constants.js';
import { FALANTES } from '../transbordo/constants.js';
import {
  LIMITES_DO_RESUMO_DA_CONVERSA as LIMITES,
  ORIGENS_DO_RESUMO_DA_CONVERSA,
  PEDIDO_DO_RESUMO_DA_CONVERSA,
} from './constants.js';

/**
 * @typedef {{ direcao: string, conteudo: string | null, transcricao: string | null }} MensagemDoTrecho
 */

/** @param {string} texto @param {number} limite */
const cortar = (texto, limite) =>
  texto.length > limite ? `${texto.slice(0, limite).trimEnd()}…` : texto;

/** @param {MensagemDoTrecho} mensagem */
function textoMascarado(mensagem) {
  const bruto = (mensagem.conteudo || mensagem.transcricao || '').trim();

  return bruto ? String(mascararDadosSensiveis(bruto)).replace(/\s+/gu, ' ') : '';
}

/** @param {MensagemDoTrecho} mensagem */
const doCliente = (mensagem) => mensagem.direcao === DIRECOES_DA_MENSAGEM.ENTRADA;

/**
 * Há fala do cliente para resumir? Sem ela (só mensagens automáticas ou mídia sem texto), não
 * há o que gravar.
 *
 * @param {MensagemDoTrecho[]} mensagens
 */
export const temFalaDoCliente = (mensagens) =>
  mensagens.some((mensagem) => doCliente(mensagem) && textoMascarado(mensagem) !== '');

/**
 * O pedido ao modelo: só a conversa, mascarada, com a fala do cliente delimitada. Nenhum dado do
 * CRM entra.
 *
 * @param {MensagemDoTrecho[]} mensagens  da mais antiga para a mais nova
 */
export function pedidoDoResumoDaConversa(mensagens) {
  const trecho = mensagens
    .map((mensagem) => {
      const texto = cortar(textoMascarado(mensagem), LIMITES.CARACTERES_POR_MENSAGEM);

      if (!texto) {
        return '';
      }

      return doCliente(mensagem)
        ? `${FALANTES.CLIENTE}: ${delimitarDoCliente(texto)}`
        : `${FALANTES.EMPRESA}: ${texto}`;
    })
    .filter(Boolean)
    .join('\n');

  return [
    { role: 'system', content: PEDIDO_DO_RESUMO_DA_CONVERSA },
    { role: 'user', content: trecho },
  ];
}

/**
 * A resposta do modelo, mascarada de novo, em linhas; `null` se não sobrou texto.
 *
 * @param {string} texto
 * @returns {string | null}
 */
export function resumoDaIA(texto) {
  const linhas = String(mascararDadosSensiveis(texto ?? '') ?? '')
    .split('\n')
    .map((linha) => linha.replace(/^\s*[-*•#]+\s*/u, '').trim())
    .filter(Boolean)
    .slice(0, LIMITES.LINHAS_DA_IA)
    .map((linha) => cortar(linha, LIMITES.CARACTERES_POR_LINHA));

  return linhas.length > 0 ? cortar(linhas.join('\n'), LIMITES.CARACTERES_DO_RESUMO) : null;
}

/**
 * Alternativa sem IA: as últimas falas do cliente, em ordem e mascaradas.
 *
 * @param {MensagemDoTrecho[]} mensagens  da mais antiga para a mais nova
 * @returns {string}
 */
export function resumoSemIA(mensagens) {
  const falas = mensagens
    .filter(doCliente)
    .map(textoMascarado)
    .filter(Boolean)
    .slice(-LIMITES.FALAS_SEM_IA)
    .map((fala) => `${FALANTES.CLIENTE}: ${cortar(fala, LIMITES.CARACTERES_POR_FALA)}`);

  return cortar(
    ['Resumo automático indisponível; últimas mensagens do cliente:', ...falas].join('\n'),
    LIMITES.CARACTERES_DO_RESUMO,
  );
}

/**
 * O texto que vai à ficha, com a origem (para o log).
 *
 * @param {MensagemDoTrecho[]} mensagens
 * @param {string | null} daIA  o texto já lido por `resumoDaIA`, ou `null`
 */
export function textoParaAFicha(mensagens, daIA) {
  return daIA
    ? { origem: ORIGENS_DO_RESUMO_DA_CONVERSA.IA, resumo: daIA }
    : { origem: ORIGENS_DO_RESUMO_DA_CONVERSA.MENSAGENS, resumo: resumoSemIA(mensagens) };
}
