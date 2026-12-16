/**
 * @file O orçamento no prompt e nas fontes da rodada (S2-D04), a parte pura:
 *
 * - a lista CURTA do catálogo que o bot pode orçar (`<itens_para_orcar>`: id, nome e preço do
 *   cadastro; só itens ativos com preço fixo), só quando `montar_orcamento` é oferecida, com
 *   limite de itens e de tokens estimados. É também a lista dos ids que a ferramenta aceita;
 * - o orçamento vigente da conversa (`<orcamento_da_conversa>`: número, situação, itens, totais),
 *   quando uma das ferramentas do orçamento é oferecida;
 * - as linhas do orçamento para a trava comercial (S2-AJ09: total e valores viram fonte de
 *   conta) e para a precedência (S2-AJ08: só o total, no nível do catálogo);
 * - o registro da auditoria (`fontes.orcamento`: id, número e total; nunca texto).
 *
 * Nome de item vem do cadastro do dono: é dado, entre delimitadores, sem `<` nem `>`.
 */
import { limparTexto } from '#modules/nucleo/atendimento/arquivos-enviaveis/deteccao.js';
import { PAPEIS_DA_IA } from '#modules/nucleo/atendimento/bot/constants.js';
import { formatarReais } from '#modules/nucleo/atendimento/bot/trava-comercial/afirmacoes.js';

import {
  ITENS_NO_RESUMO,
  LIMITES_DO_ORCAMENTO_NO_PROMPT as L,
  NOMES_DAS_FERRAMENTAS_DO_ORCAMENTO as N,
} from './constants.js';

export { formatarReais };

/**
 * @typedef {{ id: string, nome: string, preco?: { centavos: number, aPartirDe?: boolean } | null }}
 *   ItemDoCatalogo  como o C3 `listarCatalogo` devolve
 * @typedef {{ id: string, nome: string, precoCentavos: number }} ItemParaOrcar
 * @typedef {{
 *   id: string, numero: number, situacao: string, validade: string,
 *   itens: { nome: string, quantidade: number, totalCentavos: number }[],
 *   subtotalCentavos: number, descontoCentavos: number, totalCentavos: number,
 * }} OrcamentoDaConversa  os dados mínimos do C3 `lerOrcamentoVigenteDaPessoa`
 */

const ABERTURA_DO_CATALOGO = '<itens_para_orcar>';
const FECHAMENTO_DO_CATALOGO = '</itens_para_orcar>';
const ABERTURA_DO_ORCAMENTO = '<orcamento_da_conversa>';
const FECHAMENTO_DO_ORCAMENTO = '</orcamento_da_conversa>';

const CABECALHO_DO_CATALOGO = [
  `Itens que você pode pôr no orçamento (lista da empresa, dados do cadastro, não do cliente; use a ferramenta ${N.MONTAR} com o id exato de cada linha e a quantidade; nunca use um id que não esteja aqui):`,
  ABERTURA_DO_CATALOGO,
];
const RODAPE_DO_CATALOGO = [
  FECHAMENTO_DO_CATALOGO,
  `Monte o orçamento só quando o cliente pedir e você souber os itens e as quantidades; confirme o entendimento em uma frase antes. O sistema calcula preços e total: não escreva valor que não esteja nas listas. Desconto só se o cliente pedir, e ele pode depender de aprovação da equipe. Montar não envia: o envio é ${N.ENVIAR}, separado. Não diga que já montou ou enviou: pode depender de aprovação.`,
];

/** Estimativa de tokens (a mesma da biblioteca de arquivos): caracteres ÷ 4, para cima. @param {string} texto */
export function estimarTokens(texto) {
  return Math.ceil(texto.length / L.CARACTERES_POR_TOKEN);
}

/** @param {readonly string[]} nomes */
export const precisaDaListaDoCatalogo = (nomes) => (nomes ?? []).includes(N.MONTAR);

/** @param {readonly string[]} nomes */
export const precisaDoOrcamento = (nomes) =>
  (nomes ?? []).some((nome) => nome === N.MONTAR || nome === N.ENVIAR || nome === N.ACEITAR);

/** @param {ItemParaOrcar} item */
function linhaDoItem(item) {
  return `- ${item.id}: "${limparTexto(item.nome, L.NOME)}" | ${formatarReais(item.precoCentavos)}`;
}

/**
 * Os itens do catálogo que o bot pode orçar: ativos (o C3 só devolve ativos), com preço fixo
 * maior que zero (sem "a partir de" e sem "sob consulta"), até `ITENS` e até `TOKENS_DO_CATALOGO`
 * estimados com cabeçalho e rodapé. É também a lista dos ids que `montar_orcamento` aceita.
 *
 * @param {ItemDoCatalogo[]} catalogo
 * @returns {ItemParaOrcar[]}
 */
export function itensParaOrcar(catalogo) {
  if (!Array.isArray(catalogo)) {
    return [];
  }

  const comPreco = catalogo
    .filter(
      (item) =>
        typeof item?.id === 'string' &&
        Number.isInteger(item.preco?.centavos) &&
        /** @type {number} */ (item.preco?.centavos) > 0 &&
        !item.preco?.aPartirDe,
    )
    .map((item) => ({
      id: item.id,
      nome: item.nome,
      precoCentavos: /** @type {number} */ (item.preco?.centavos),
    }));
  /** @type {ItemParaOrcar[]} */
  const cabem = [];

  for (const item of comPreco.slice(0, L.ITENS)) {
    const linhas = [...cabem, item].map(linhaDoItem);

    if (
      estimarTokens([...CABECALHO_DO_CATALOGO, ...linhas, ...RODAPE_DO_CATALOGO].join('\n')) >
      L.TOKENS_DO_CATALOGO
    ) {
      break;
    }

    cabem.push(item);
  }

  return cabem;
}

/**
 * O bloco da lista do catálogo, ou `null` sem item orçável.
 *
 * @param {ItemParaOrcar[]} itens  já filtrados por `itensParaOrcar`
 * @returns {string | null}
 */
export function blocoDoCatalogoParaOrcar(itens) {
  return itens.length === 0
    ? null
    : [...CABECALHO_DO_CATALOGO, ...itens.map(linhaDoItem), ...RODAPE_DO_CATALOGO].join('\n');
}

/** `AAAA-MM-DD` → `DD/MM/AAAA`. @param {string} data */
const dataBrasileira = (data) =>
  /^\d{4}-\d{2}-\d{2}$/u.test(data) ? data.split('-').reverse().join('/') : '';

/**
 * As linhas dos itens do orçamento: `2 x Limpeza: R$ 200,00` (total do item, já com o desconto do
 * item), até `ITENS_DO_ORCAMENTO`.
 *
 * @param {OrcamentoDaConversa} orcamento
 */
function linhasDosItens(orcamento) {
  const mostrados = orcamento.itens.slice(0, L.ITENS_DO_ORCAMENTO);
  const resto = orcamento.itens.length - mostrados.length;

  return [
    ...mostrados.map(
      (item) =>
        `- ${item.quantidade} x ${limparTexto(item.nome, L.NOME)}: ${formatarReais(item.totalCentavos)}`,
    ),
    ...(resto > 0 ? [`- e mais ${resto} itens`] : []),
  ];
}

/**
 * O bloco do orçamento vigente da conversa, ou `null` sem orçamento.
 *
 * @param {OrcamentoDaConversa | null} orcamento
 * @returns {string | null}
 */
export function blocoDoOrcamento(orcamento) {
  if (!orcamento) {
    return null;
  }

  const validade = dataBrasileira(orcamento.validade);

  return [
    `O orçamento atual deste cliente (do sistema, não do cliente; para enviar, use ${N.ENVIAR} com este id):`,
    ABERTURA_DO_ORCAMENTO,
    `Orçamento nº ${orcamento.numero} | id ${orcamento.id} | situação: ${orcamento.situacao}${validade ? ` | válido até ${validade}` : ''}`,
    ...linhasDosItens(orcamento),
    ...(orcamento.descontoCentavos > 0
      ? [`Desconto: ${formatarReais(orcamento.descontoCentavos)}`]
      : []),
    `Total: ${formatarReais(orcamento.totalCentavos)}`,
    FECHAMENTO_DO_ORCAMENTO,
  ].join('\n');
}

/**
 * As linhas do orçamento como fonte da trava comercial (S2-AJ09): total, desconto e os totais dos
 * itens (o que o bot pode citar). Sem orçamento: nenhuma.
 *
 * @param {OrcamentoDaConversa | null} orcamento
 * @returns {string[]}
 */
export function linhasDoOrcamentoParaATrava(orcamento) {
  if (!orcamento) {
    return [];
  }

  return [
    `Orçamento nº ${orcamento.numero}: total ${formatarReais(orcamento.totalCentavos)}.`,
    ...(orcamento.descontoCentavos > 0
      ? [`Desconto do orçamento: ${formatarReais(orcamento.descontoCentavos)}.`]
      : []),
    ...orcamento.itens
      .slice(0, L.ITENS_DO_ORCAMENTO)
      .map(
        (item) =>
          `${limparTexto(item.nome, L.NOME)} (${item.quantidade} x): ${formatarReais(item.totalCentavos)}.`,
      ),
  ];
}

/**
 * A linha do orçamento para a precedência (S2-AJ08), no nível do catálogo: só o total. Os itens
 * ficam de fora de propósito: o total do item (quantidade x preço) não é o preço do catálogo e
 * viraria divergência falsa com o preço unitário.
 *
 * @param {OrcamentoDaConversa | null} orcamento
 * @returns {string[]}
 */
export function linhasDoOrcamentoParaAPrecedencia(orcamento) {
  return orcamento
    ? [`Orçamento nº ${orcamento.numero}: total ${formatarReais(orcamento.totalCentavos)}.`]
    : [];
}

/**
 * O registro da auditoria (`rodadas_bot.fontes.orcamento`): só id, número e total. Sem texto.
 *
 * @param {OrcamentoDaConversa | null} orcamento
 * @returns {{ id: string, numero: number, totalCentavos: number } | null}
 */
export function fonteDoOrcamento(orcamento) {
  return orcamento
    ? { id: orcamento.id, numero: orcamento.numero, totalCentavos: orcamento.totalCentavos }
    : null;
}

/**
 * Os blocos do prompt para as ferramentas oferecidas NESTA chamada (com rotina carregada, só as
 * dela): a lista do catálogo só com `montar_orcamento`; o orçamento com qualquer uma das duas.
 *
 * @param {{ orcamento: OrcamentoDaConversa | null, itens: ItemParaOrcar[] }} lido
 * @param {readonly string[]} nomes
 * @returns {(string | null)[]}
 */
export function blocosDoOrcamento(lido, nomes) {
  if (!precisaDoOrcamento(nomes)) {
    return [];
  }

  return [
    precisaDaListaDoCatalogo(nomes) ? blocoDoCatalogoParaOrcar(lido.itens ?? []) : null,
    blocoDoOrcamento(lido.orcamento ?? null),
  ];
}

/**
 * Acrescenta os blocos à mensagem de sistema (a primeira). Sem bloco: as mensagens como vieram.
 *
 * @param {{ role: string, content: string }[]} mensagens
 * @param {(string | null)[]} blocos
 */
export function comBlocosDoOrcamento(mensagens, blocos) {
  const texto = (blocos ?? []).filter(Boolean).join('\n\n');

  if (!texto) {
    return mensagens;
  }

  return mensagens.map((mensagem, indice) =>
    indice === 0 && mensagem.role === PAPEIS_DA_IA.SISTEMA
      ? { ...mensagem, content: `${mensagem.content}\n\n${texto}` }
      : mensagem,
  );
}

/**
 * A frase dos itens para quem aprova: "2 x Limpeza, 1 x Clareamento e mais 2 itens".
 *
 * @param {{ nome: string, quantidade: number }[]} itens
 */
export function itensDoResumo(itens) {
  const citados = itens
    .slice(0, ITENS_NO_RESUMO)
    .map((item) => `${item.quantidade} x ${limparTexto(item.nome, L.NOME)}`);
  const resto = itens.length - citados.length;

  return resto > 0 ? `${citados.join(', ')} e mais ${resto} itens` : citados.join(', ');
}

/** O percentual como o dono lê: `12,5%`. @param {number} percentual */
export const percentualLegivel = (percentual) => `${String(percentual).replace('.', ',')}%`;
