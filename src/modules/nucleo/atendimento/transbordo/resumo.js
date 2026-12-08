/**
 * @file Montagem do resumo do transbordo (S1-D05): o trecho que vai ao modelo, a alternativa sem
 * IA e o texto dos valores coletados. Funções puras, sem log. Tudo o que sai daqui passa pelo
 * mascaramento do C11.
 */
import { mascararDadosSensiveis } from '../bot/protecao/mascarar.js';
import { delimitarDoCliente } from '../bot/protecao/prompt.js';
import { DIRECOES_DA_MENSAGEM } from '../constants.js';
import { FALANTES, LIMITES_DO_RESUMO, PEDIDO_DO_RESUMO } from './constants.js';

/**
 * @typedef {{ direcao: string, conteudo: string | null, transcricao: string | null }} MensagemDoTrecho
 * @typedef {{ chave: string, rotulo: string, tipo: string,
 *   opcoes?: { valor: string, rotulo: string }[] }} CampoLegivel
 */

/** @param {string} texto @param {number} limite */
const cortar = (texto, limite) =>
  texto.length > limite ? `${texto.slice(0, limite).trimEnd()}…` : texto;

/** O texto da mensagem (ou a transcrição do áudio), mascarado **antes** do corte. */
function textoMascarado(mensagem) {
  const bruto = (mensagem.conteudo || mensagem.transcricao || '').trim();

  return bruto ? String(mascararDadosSensiveis(bruto)) : '';
}

const doCliente = (mensagem) => mensagem.direcao === DIRECOES_DA_MENSAGEM.ENTRADA;

/**
 * Há fala do cliente para resumir?
 *
 * @param {MensagemDoTrecho[]} mensagens
 */
export const temFalaDoCliente = (mensagens) =>
  mensagens.some((mensagem) => doCliente(mensagem) && textoMascarado(mensagem) !== '');

/**
 * Alternativa sem IA: as últimas falas do cliente, em ordem.
 *
 * @param {MensagemDoTrecho[]} mensagens  da mais antiga para a mais nova
 * @returns {string[]}
 */
export function resumoSemIA(mensagens) {
  return mensagens
    .filter(doCliente)
    .map((mensagem) => textoMascarado(mensagem).replace(/\s+/gu, ' '))
    .filter(Boolean)
    .slice(-LIMITES_DO_RESUMO.FALAS_SEM_IA)
    .map((fala) => cortar(fala, LIMITES_DO_RESUMO.CARACTERES_POR_FALA));
}

/**
 * O pedido ao modelo: só a conversa, mascarada e com a fala do cliente delimitada. Nenhum dado
 * do CRM entra, então o texto devolvido não depende de quem está olhando.
 *
 * @param {MensagemDoTrecho[]} mensagens  da mais antiga para a mais nova
 */
export function pedidoDoResumo(mensagens) {
  const trecho = mensagens
    .map((mensagem) => {
      const texto = cortar(textoMascarado(mensagem), LIMITES_DO_RESUMO.CARACTERES_POR_MENSAGEM);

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
    { role: 'system', content: PEDIDO_DO_RESUMO },
    { role: 'user', content: trecho },
  ];
}

/**
 * A resposta do modelo em linhas, mascarada de novo.
 *
 * @param {string} texto
 * @returns {string[]}
 */
export function linhasDaIA(texto) {
  return String(mascararDadosSensiveis(texto) ?? '')
    .split('\n')
    .map((linha) => linha.replace(/^\s*[-*•#]+\s*/u, '').trim())
    .filter(Boolean)
    .slice(0, LIMITES_DO_RESUMO.LINHAS_DA_IA)
    .map((linha) => cortar(linha, LIMITES_DO_RESUMO.CARACTERES_POR_LINHA));
}

/** @param {unknown} valor @param {CampoLegivel} campo */
function valorEmTexto(valor, campo) {
  if (Array.isArray(valor)) {
    return valor.map((item) => valorEmTexto(item, campo)).join(', ');
  }

  if (typeof valor === 'boolean') {
    return valor ? 'Sim' : 'Não';
  }

  if (valor instanceof Date) {
    return valor.toISOString();
  }

  if (valor === null || valor === undefined || typeof valor === 'object') {
    return '';
  }

  return campo.opcoes?.find((opcao) => opcao.valor === valor)?.rotulo ?? String(valor);
}

/**
 * Os dados coletados preenchidos que o leitor pode ler, na ordem dos campos do CRM.
 *
 * @param {CampoLegivel[]} campos  os marcados para coleta **e** legíveis ao leitor
 * @param {Record<string, unknown>} valores  o que o CRM devolveu ao leitor
 */
export function dadosColetados(campos, valores) {
  return campos
    .map((campo) => ({
      chave: campo.chave,
      rotulo: campo.rotulo,
      tipo: campo.tipo,
      valor: valorEmTexto(valores[campo.chave], campo).trim(),
    }))
    .filter((dado) => dado.valor !== '');
}
