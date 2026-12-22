/**
 * @file Funções puras do copiloto do atendente (S2-G01, S2-G02): o pedido de melhoria do texto, a
 * conferência do que o modelo devolveu e a conversa no formato do resumo. Tudo passa pelo
 * mascaramento do C11; nada aqui chama o modelo nem o banco.
 */
import { mascararDadosSensiveis } from '../bot/protecao/mascarar.js';
import {
  CONSULTA_A_BASE,
  LIMITES_DO_COPILOTO,
  LINHA_DO_RASCUNHO,
  PEDIDO_DA_CONSULTA,
  PEDIDO_DA_MELHORIA,
} from './constants.js';

const MARCA_DO_TEXTO = /<\s*\/?\s*texto_do_atendente[^>]*>/giu;
const NUMERO = /\d+(?:[.,]\d+)*/gu;
const MARCA_DA_PERGUNTA = /<\s*\/?\s*pergunta_do_atendente[^>]*>/giu;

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

/**
 * O pedido da consulta à base (S3-D06). Os trechos entram depois, pelo bloco da busca híbrida; a
 * pergunta vai delimitada, como dado.
 *
 * @param {string} pergunta
 * @returns {{ role: string, content: string }[]}
 */
export function pedidoDaConsulta(pergunta) {
  return [
    { role: 'system', content: PEDIDO_DA_CONSULTA },
    {
      role: 'user',
      content: `<pergunta_do_atendente>\n${pergunta.replaceAll(MARCA_DA_PERGUNTA, ' ').trim()}\n</pergunta_do_atendente>`,
    },
  ];
}

/**
 * A resposta do modelo à consulta, conferida contra os trechos enviados. `null` (sem resposta)
 * quando: não é o JSON pedido, o modelo disse que a base não cobre, não citou trecho que foi
 * enviado, ou trouxe número que os trechos citados não têm.
 *
 * @template {{ trechoId: string, documentoId: string, titulo: string, texto: string }} T
 * @param {string | null | undefined} saida
 * @param {T[]} trechos  os que foram ao modelo
 * @returns {{ resposta: string, citados: T[] } | null}
 */
export function lerConsulta(saida, trechos) {
  const json = /\{[\s\S]*\}/u.exec(String(saida ?? ''))?.[0];
  let lido;

  try {
    lido = JSON.parse(json ?? '');
  } catch {
    return null;
  }

  const resposta = typeof lido?.resposta === 'string' ? lido.resposta.trim() : '';

  if (lido?.coberta !== true || !resposta || resposta.length > CONSULTA_A_BASE.RESPOSTA_MAX) {
    return null;
  }

  const fontes = new Set(Array.isArray(lido.fontes) ? lido.fontes : []);
  const citados = trechos.filter((t) => fontes.has(`${t.documentoId}#${t.trechoId}`));
  const referencia = citados.map((t) => `${t.titulo} ${t.texto}`).join(' ');

  return citados.length > 0 && numerosNovos(referencia, resposta).length === 0
    ? { resposta, citados }
    : null;
}
