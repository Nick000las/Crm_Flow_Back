/**
 * @file O que o cliente escreveu diz sobre uma comissão (M7.4): percentuais (separando comissão de
 * taxa de cartão), valores, custo e vencimento. Funções puras sobre texto já normalizado
 * (`#core/assistente/conversa.js`). Na dúvida devolvem mais de um valor, e o assistente pergunta.
 */
import { COMISSAO, VENCIMENTOS_DA_COMISSAO } from '../constants.js';

const PADRAO_PERCENTUAL = /(\d+(?:[.,]\d+)?)\s*(?:%|por cento\b)/gu;
const SEM_SUPORTE = 'sem_suporte';
const PADRAO_REAIS = /r\$\s*(\d[\d.]*(?:,\d{1,2})?)|(\d[\d.]*(?:,\d{1,2})?)\s*reais\b/gu;
const NOS_DOIS = /^ (?:nos dois|em ambos|no credito e (?:no )?debito)\b/u;
const TAXA_DEPOIS = /^ (?:de taxa|da taxa|na taxa|(?:no |de |do )?(?:cartao de )?(credito|debito))\b/u;
const TAXA_ANTES = /\b(taxa|tarifa|maquininha|maquina|credito|debito)(?:[^\p{L}\d]+\p{L}+){0,3}[^\p{L}\d]*$/u;
const CUSTO = String.raw`(?:custos?|laboratorio|material|materiais)\b`;
const PADRAO_CUSTO = new RegExp(`\\b${CUSTO}`, 'u');
const PADRAO_TAXA = /\b(?:taxas?|tarifas?)\b/u;
/** "aumenta 5%" não diz quanto a comissão fica; "aumenta para 50%" diz. */
const RELATIVO =
  /\b(?:(?:aument|acrescent|reduz|diminu|sob|sub|baix)\p{L}*(?: (?!para\b)\p{L}+){0,4}|mais|menos) $/u;
/** "todo dia 5" e "todo mês" são quando, não quem. */
const TODO_PERIODO =
  /\btod[oa]s?(?: [oa]s?)?(?: (?:primeiro|quinto|ultimo))? (?:dias?|mes|meses|semanas?|anos?|vez|vezes)\b/gu;
/** "todo o custo" e "em todos os atendimentos" também não dizem quem recebe. */
const TODA_COISA =
  /\btod[oa]s?(?: [oa]s?)? (?:custos?|valor|taxas?|atendimentos?|contas?|vendas?|pagamentos?|categorias|especialidades|convenios)\b/gu;
const NAO_PARA_TODOS = /\bnao(?: \p{L}+){0,2} (?:tod[oa]s?|qualquer)\b/gu;

/** "sem esquecer o custo" não nega. @param {string} alvo */
const negado = (alvo) =>
  new RegExp(`\\b(?:sem|nao)(?!(?: \\p{L}+){0,2} esquec)(?: (?!(?:e|com|mas)\\b)(?!(?<!\\bnao )(?<!\\bnao est(?:ou|a) )(?:descont|abat|tir)ando\\b)\\p{L}+){0,3} ${alvo}`, 'u');
const SEM_CUSTO = negado(CUSTO);
const SEM_TAXA = negado(String.raw`(?:taxas?|tarifas?)\b`);

/** @param {string} escrito `1.500,50` ou `12.5` */
const numero = (escrito) =>
  Number(escrito.includes(',') ? escrito.replace(/\./gu, '').replace(',', '.') : escrito);

/**
 * Cada percentual do texto, pelo papel: a comissão, ou a taxa do cartão no crédito, no débito ou
 * nos dois (`taxa` quando não diz em qual). `relativo`: "aumenta 5%".
 *
 * @param {string} texto
 */
export function percentuaisDitos(texto) {
  const achados = [...texto.matchAll(PADRAO_PERCENTUAL)];
  const ditos = { comissao: [], credito: [], debito: [], taxa: [], relativo: [] };

  // Onde acaba o percentual anterior, já com o "no crédito" dele, que não vale para o seguinte.
  let inicio = 0;

  achados.forEach((achado) => {
    const fim = achado.index + achado[0].length;
    const antes = texto.slice(inicio, achado.index);
    const depois = texto.slice(fim);
    const doLado = TAXA_DEPOIS.exec(depois);

    const nosDois = NOS_DOIS.exec(depois);

    inicio = fim + ((nosDois ?? doLado)?.[0].length ?? 0);

    const valor = numero(achado[1]);

    if (nosDois) {
      ditos.credito.push(valor);
      ditos.debito.push(valor);

      return;
    }

    const deAntes = TAXA_ANTES.exec(antes);
    const semTaxa = RELATIVO.test(antes) ? 'relativo' : 'comissao';
    const papel = doLado?.[1] ?? deAntes?.[1] ?? (doLado ? 'taxa' : semTaxa);

    ditos[ditos[papel] ? papel : 'taxa'].push(valor);
  });

  return ditos;
}

/** Os valores em reais, em centavos. @param {string} texto */
export const centavosDitos = (texto) =>
  [...texto.matchAll(PADRAO_REAIS)].map(([, comSimbolo, porExtenso]) => {
    const escrito = comSimbolo ?? porExtenso;
    // "1.500" é mil e quinhentos: em dinheiro, o ponto separa milhar.
    const semMilhar = escrito.includes(',') ? escrito : escrito.replace(/\.(?=\d{3}(?:\D|$))/gu, '');

    return Math.round(numero(semMilhar) * COMISSAO.CENTESIMOS);
  });

/**
 * Descontar o custo (`true`), não descontar (`false`) ou nada dito (`null`).
 *
 * @param {string} texto
 */
export function custoDito(texto) {
  return PADRAO_CUSTO.test(texto) ? !SEM_CUSTO.test(texto) : null;
}

/** O mesmo para a taxa do cartão, com esse nome ou só como "3% no crédito". @param {string} texto */
export function taxaDita(texto) {
  const { credito, debito, taxa } = percentuaisDitos(texto);

  return PADRAO_TAXA.test(texto) || [...credito, ...debito, ...taxa].some((valor) => valor > 0) ? !SEM_TAXA.test(texto) : null;
}

/**
 * Os vencimentos citados. "10 dias úteis" e "dia 5 deste mês" não existem na regra: saem com um
 * tipo que nada confirma, e o assistente pergunta.
 *
 * @param {string} texto
 */
export const vencimentosDitos = (texto) => [
  ...(/\bmesmo dia\b|\bna hora\b|\bno ato\b/u.test(texto)
    ? [{ tipo: VENCIMENTOS_DA_COMISSAO.MESMO_DIA }]
    : []),
  ...[...texto.matchAll(/\b(\d{1,3}) dias?( uteis| util)?\b/gu)].map(([, dias, uteis]) => ({
    tipo: uteis ? SEM_SUPORTE : VENCIMENTOS_DA_COMISSAO.DIAS_DEPOIS,
    dias: Number(dias),
  })),
  ...[...texto.matchAll(/\bdia (\d{1,2})\b( (?:deste|desse|do mesmo) mes\b)?/gu)].map(([, dia, nesteMes]) => ({
    tipo: nesteMes ? SEM_SUPORTE : VENCIMENTOS_DA_COMISSAO.DIA_DO_MES_SEGUINTE,
    dia: Number(dia),
  })),
];

/** A regra vale para qualquer um. @param {string} texto */
export const paraTodosDito = (texto) =>
  /\btod[oa]s?\b|\bqualquer\b|\bgeral\b|\bequipe\b|\bcada (?:um|uma|pessoa|profissional|vendedora?)\b/u.test(
    texto.replace(TODO_PERIODO, ' ').replace(TODA_COISA, ' ').replace(NAO_PARA_TODOS, ' '),
  );
