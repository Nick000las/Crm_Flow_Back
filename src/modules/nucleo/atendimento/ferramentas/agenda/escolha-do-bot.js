/**
 * @file A escolha que a agenda pede ao bot (S3-A05, AG-07): o schema da saída e a instrução ao
 * modelo em linguagem simples. As opções são nomes do cadastro do dono (nunca o texto do
 * cliente, nunca ids). Funções puras.
 */
import { z } from 'zod';

import { LIMITES_DA_AGENDA_NO_BOT as L } from './constants.js';

export const CAMPOS_DA_ESCOLHA_NO_BOT = Object.freeze(['servico', 'unidade', 'profissional']);
export const MOTIVOS_DA_ESCOLHA_NO_BOT = Object.freeze([
  'escolher',
  'ambiguo',
  'nao_encontrado',
  'nao_atende',
]);

/** A escolha na saída da ferramenta (`null` quando nada falta escolher). */
export const esquemaDaEscolha = z
  .object({
    campo: z.enum(/** @type {[string, ...string[]]} */ ([...CAMPOS_DA_ESCOLHA_NO_BOT])),
    motivo: z.enum(/** @type {[string, ...string[]]} */ ([...MOTIVOS_DA_ESCOLHA_NO_BOT])),
    opcoes: z.array(z.string()).max(L.OPCOES_DA_ESCOLHA),
    maisOpcoes: z.boolean(),
  })
  .nullable();

const O_QUE = Object.freeze({
  servico: { nome: 'serviço', pergunta: 'qual serviço ele quer' },
  unidade: { nome: 'unidade', pergunta: 'em qual unidade ele prefere' },
  profissional: { nome: 'profissional', pergunta: 'com qual profissional ele prefere' },
});

/** `A`, `A ou B`, `A, B ou C`. @param {string[]} nomes */
function lista(nomes) {
  return nomes.length <= 1
    ? (nomes[0] ?? '')
    : `${nomes.slice(0, -1).join(', ')} ou ${nomes.at(-1)}`;
}

/**
 * A instrução ao modelo para o pedido de escolha.
 *
 * @param {{ campo: string, motivo: string, opcoes: string[], maisOpcoes: boolean }} escolha
 * @param {{ antesDe?: string }} [opcoes]  `antesDe`: o que fica para depois da escolha
 * @returns {string}
 */
export function textoDaEscolha(escolha, { antesDe = 'consultar horários' } = {}) {
  const { nome, pergunta } = O_QUE[escolha.campo];
  const abertura = {
    escolher: `Antes de ${antesDe}, pergunte ao cliente ${pergunta}`,
    ambiguo: `Mais de um(a) ${nome} combina com o que o cliente disse. Pergunte ${pergunta}`,
    nao_encontrado: `Não há ${nome} com esse nome. Pergunte ${pergunta}`,
    nao_atende: `Esse(a) ${nome} não atende esse pedido. Pergunte ${pergunta}`,
  }[escolha.motivo];

  if (escolha.opcoes.length === 0) {
    return `Não há ${nome} com esse nome. Diga isso ao cliente, sem inventar opções.`;
  }

  const outras = escolha.maisOpcoes ? ' (há outras: se o cliente citar outro nome, use-o)' : '';
  const tantoFaz =
    escolha.campo === 'profissional'
      ? ' Se o cliente disser que tanto faz, consulte de novo com qualquerProfissional: true.'
      : '';

  return (
    `${abertura}: ${lista(escolha.opcoes)}${outras}.${tantoFaz} ` +
    `Não ofereça horário nem invente outra opção até o cliente escolher.`
  );
}
