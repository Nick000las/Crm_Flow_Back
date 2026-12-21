/**
 * @file A parte pura do assistente (M8.2): monta o pedido ao modelo, lê a resposta e confere se
 * o que ele preencheu foi mesmo dito pelo cliente.
 */
import { z } from 'zod';

import { semCerca } from '#shared/text/sem-cerca.js';

import { ACAO, AUTOR, LIMITES_DO_ASSISTENTE, SITUACAO } from './constants.js';

/**
 * @typedef {{ autor: string, texto: string }} MensagemDaConversa
 * @typedef {import('#core/types/module.js').CampoDecisivo} CampoDecisivo
 */

const FORMATO = `Responda SOMENTE com um JSON, sem texto em volta, em uma destas formas:
{"situacao":"pergunta","texto":"a pergunta ao cliente"}
{"situacao":"proposta","acao":"criar","dados":{...},"citacoes":{"campo":"trecho"}}
{"situacao":"proposta","acao":"alterar","id":"id do item existente","dados":{só os campos que mudam},"citacoes":{"campo":"trecho"}}
{"situacao":"nao_suportada","texto":"o que você ainda não configura"}

Regras:
- Nunca suponha um dado que o cliente não disse. Falta um dado? Use "pergunta", uma de cada vez.
- Em "citacoes", copie do CLIENTE, letra por letra, o trecho curto que diz o valor de cada campo pedido abaixo (ex.: "1 dia antes"). Um "sim" não basta: se for o caso, pergunte pelo valor.
- Se o pedido não é sobre o que você configura aqui, use "nao_suportada". Não force o encaixe.
- Você não salva nada: o cliente vê a prévia e confirma. Não diga que já configurou.
- Escreva em português do Brasil, curto e direto.`;

/**
 * @param {string} instrucoes  as do alvo, já com os dados da empresa
 * @param {MensagemDaConversa[]} mensagens
 */
export const montarPedido = (instrucoes, mensagens) => [
  {
    role: 'system',
    content: `Você é o assistente de configuração da plataforma.\n\n${instrucoes}\n\n${FORMATO}`,
  },
  ...mensagens.map(({ autor, texto }) => ({
    role: autor === AUTOR.CLIENTE ? 'user' : 'assistant',
    content: texto,
  })),
];

const texto = z.string().trim().min(1).max(LIMITES_DO_ASSISTENTE.TEXTO);
const dados = z.record(z.string(), z.unknown());
// Citação malformada é só a falta dela: o campo vira pergunta.
const citacoes = z.record(z.string(), z.unknown()).catch({});

const respostaSchema = z.union([
  z.object({ situacao: z.literal(SITUACAO.PERGUNTA), texto }),
  z.object({ situacao: z.literal(SITUACAO.NAO_SUPORTADA), texto }),
  z.object({
    situacao: z.literal(SITUACAO.PROPOSTA),
    acao: z.literal(ACAO.CRIAR),
    dados,
    citacoes,
  }),
  z.object({
    situacao: z.literal(SITUACAO.PROPOSTA),
    acao: z.literal(ACAO.ALTERAR),
    id: z.string().uuid().toLowerCase(),
    dados,
    citacoes,
  }),
]);

/**
 * @param {string} resposta
 * @returns {z.infer<typeof respostaSchema> | null} nulo se não é o JSON combinado
 */
export function interpretarResposta(resposta) {
  try {
    return respostaSchema.safeParse(JSON.parse(semCerca(resposta))).data ?? null;
  } catch {
    return null;
  }
}

/** Sem acento, caixa nem espaço repetido, para comparar o que foi dito. @param {unknown} valor */
export const normalizar = (valor) =>
  String(valor ?? '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/\s+/gu, ' ')
    .trim();

/** @param {MensagemDaConversa[]} mensagens */
const falasDoCliente = (mensagens) =>
  mensagens.filter(({ autor }) => autor === AUTOR.CLIENTE).map(({ texto: fala }) => fala);

const LETRA_OU_NUMERO = /[\p{L}\p{N}]/u;

/** `trecho` aparece em `fala` sem cortar palavra no meio. @param {string} fala @param {string} trecho */
function contem(fala, trecho) {
  for (let i = fala.indexOf(trecho); i !== -1; i = fala.indexOf(trecho, i + 1)) {
    if (
      !LETRA_OU_NUMERO.test(fala[i - 1] ?? '') &&
      !LETRA_OU_NUMERO.test(fala[i + trecho.length] ?? '')
    ) {
      return true;
    }
  }

  return false;
}

/**
 * As mensagens do cliente (normalizadas) em que ele escreveu este trecho.
 *
 * @param {MensagemDaConversa[]} mensagens
 * @param {unknown} trecho
 */
export function falasCom(mensagens, trecho) {
  const procurado = typeof trecho === 'string' ? normalizar(trecho) : '';

  return procurado === ''
    ? []
    : falasDoCliente(mensagens)
        .map(normalizar)
        .filter((fala) => contem(fala, procurado));
}

/**
 * O primeiro campo decisivo que o cliente não disse: o assistente pergunta em vez de assumir.
 * O trecho tem de estar numa fala dele, e o módulo confere se o trecho, no contexto da fala,
 * sustenta o valor preenchido.
 *
 * @param {CampoDecisivo[]} decisivos
 * @param {Record<string, unknown>} citado
 * @param {MensagemDaConversa[]} mensagens
 */
export function campoNaoDito(decisivos, citado, mensagens) {
  const falas = falasDoCliente(mensagens).map(normalizar);

  return decisivos.find(({ campo, confirma }) => {
    const trecho = normalizar(citado[campo]);

    return !falasCom(mensagens, citado[campo]).some((fala) => confirma({ trecho, fala, falas }));
  });
}

/** O que o cliente escreveu; no limite do banco, fica o mais recente. @param {MensagemDaConversa[]} mensagens */
export const textoDoCliente = (mensagens) =>
  falasDoCliente(mensagens).join('\n').slice(-LIMITES_DO_ASSISTENTE.TEXTO);
