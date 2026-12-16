/**
 * @file Funções puras do copiloto do atendente (S2-G01, S2-G02): o pedido de melhoria do texto, a
 * conferência do que o modelo devolveu e a conversa no formato do resumo. Tudo passa pelo
 * mascaramento do C11; nada aqui chama o modelo nem o banco.
 */
import { mascararDadosSensiveis } from '../bot/protecao/mascarar.js';
import { LIMITES_DO_COPILOTO, LINHA_DO_RASCUNHO, PEDIDO_DA_MELHORIA } from './constants.js';

const MARCA_DO_TEXTO = /<\s*\/?\s*texto_do_atendente[^>]*>/giu;
const NUMERO = /\d+(?:[.,]\d+)*/gu;

/** @param {string} texto */
const semMarcas = (texto) => texto.replaceAll(MARCA_DO_TEXTO, ' ');

/**
 * O texto tem dado sensível (CPF, CNPJ, cartão, RG ou senha)? Esses textos não vão ao provedor.
 *
 * @param {string} texto
 */
export const temDadoSensivel = (texto) => mascararDadosSensiveis(texto) !== texto;

/**
 * O pedido para melhorar o texto do atendente: o texto vai delimitado, como dado.
 *
 * @param {string} texto
 * @returns {{ role: string, content: string }[]}
 */
export function pedidoDaMelhoria(texto) {
  return [
    { role: 'system', content: PEDIDO_DA_MELHORIA },
    {
      role: 'user',
      content: `<texto_do_atendente>\n${semMarcas(texto).trim()}\n</texto_do_atendente>`,
    },
  ];
}

/** Os números do texto sem separadores (1.500,00 e 1500 contam igual). @param {string} texto */
const numerosDe = (texto) =>
  new Set((texto.match(NUMERO) ?? []).map((numero) => numero.replaceAll(/[.,]/gu, '')));

/**
 * Números que a melhoria trouxe e o original não tinha: valor, prazo ou quantidade inventados.
 *
 * @param {string} original
 * @param {string} melhorado
 * @returns {string[]}
 */
export function numerosNovos(original, melhorado) {
  const antes = numerosDe(original);

  return [...numerosDe(melhorado)].filter((numero) => !antes.has(numero));
}

/**
 * O texto melhorado lido da resposta do modelo, sem cerca de código, aspas nem a marca do
 * delimitador; `null` se veio vazio ou grande demais.
 *
 * @param {string | null | undefined} resposta
 * @returns {string | null}
 */
export function lerMelhoria(resposta) {
  const texto = semMarcas(String(resposta ?? ''))
    .trim()
    .replace(/^```(?:\w+)?\s*([\s\S]*?)\s*```$/u, '$1')
    .trim()
    .replace(/^["“]([\s\S]*)["”]$/u, '$1')
    .trim();

  return texto && texto.length <= LIMITES_DO_COPILOTO.TEXTO_MAX ? texto : null;
}

/**
 * O rascunho vai à mensagem de sistema antes da blindagem do C11.
 *
 * @param {{ role: string, content: string }[]} mensagens
 */
export function comLinhaDoRascunho(mensagens) {
  const [sistema, ...resto] = mensagens;

  return [{ ...sistema, content: `${sistema.content}\n\n${LINHA_DO_RASCUNHO}` }, ...resto];
}

/**
 * As mensagens da conversa no formato do resumo (S1-B10); a fala do cliente é delimitada lá.
 *
 * @param {{ direcao: string, tipo?: string, texto: string | null }[]} historico
 * @returns {import('../resumo-da-conversa/resumo.js').MensagemDoTrecho[]}
 */
export const mensagensParaOResumo = (historico) =>
  historico.map((mensagem) => ({
    direcao: mensagem.direcao,
    conteudo: mensagem.texto,
    transcricao: null,
  }));
