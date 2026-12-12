/**
 * @file A fusão dos dois rankings da busca híbrida (S2-C03): Reciprocal Rank Fusion entre a
 * lista por vetor e a lista por texto, preferência por FAQ e política, rebaixamento do trecho
 * que parece tabela de preço (decisão 1 dos ajustes: o RAG não é fonte de preço nem de
 * composição) e os cortes do bloco (top-k, caracteres por trecho e tokens totais). Funções puras.
 */
import { BLOCO, CATEGORIAS_PREFERIDAS, FUSAO, TABELA_DE_PRECO } from './constants.js';

/**
 * @typedef {{
 *   trechoId: string, documentoId: string, titulo: string, categoria: string | null,
 *   posicao: number, pagina: number | null, texto: string,
 * }} Candidato
 *   Uma linha de um dos dois rankings, já na ordem dele (o primeiro é o melhor).
 * @typedef {Candidato & { similaridade?: number }} CandidatoPorVetor
 * @typedef {Candidato & { relevancia?: number }} CandidatoPorTexto
 * @typedef {Candidato & {
 *   pontuacao: number, posicaoNoVetor: number | null, posicaoNoTexto: number | null,
 *   similaridade: number | null, pareceTabelaDePreco: boolean, tokens: number,
 * }} TrechoFundido
 */

const VALOR_EM_REAIS = /r\$\s*\d/giu;

/** @param {number} valor */
function arredondar(valor) {
  const fator = FUSAO.BASE_DECIMAL ** FUSAO.CASAS_DA_PONTUACAO;

  return Math.round(valor * fator) / fator;
}

/**
 * Trecho com cara de tabela de preço: muitos valores em reais, ou boa parte das linhas com um.
 *
 * @param {string} texto
 */
export function pareceTabelaDePreco(texto) {
  const valores = texto.match(VALOR_EM_REAIS)?.length ?? 0;

  if (valores >= TABELA_DE_PRECO.VALORES_MINIMOS) {
    return true;
  }

  const linhas = texto.split('\n').filter((linha) => linha.trim());

  if (linhas.length < TABELA_DE_PRECO.LINHAS_MINIMAS) {
    return false;
  }

  const comValor = linhas.filter((linha) => /r\$\s*\d/iu.test(linha)).length;

  return comValor / linhas.length >= TABELA_DE_PRECO.FRACAO_DAS_LINHAS;
}

/** @param {string} texto */
export const tokensEstimados = (texto) => Math.ceil(texto.length / BLOCO.CARACTERES_POR_TOKEN);

/**
 * RRF: cada trecho soma `peso / (K + posição)` por lista em que aparece (posição a partir de 1).
 * Depois, FAQ e política sobem (`FATOR_CATEGORIA_PREFERIDA`) e tabela de preço desce
 * (`FATOR_TABELA_DE_PRECO`). Empate: melhor posição no vetor, depois no texto, depois o id
 * (ordem estável). Uma lista vazia (busca só por texto) funciona igual.
 *
 * @param {{ porVetor: CandidatoPorVetor[], porTexto: CandidatoPorTexto[] }} listas
 * @returns {TrechoFundido[]}
 */
export function fundirRankings({ porVetor, porTexto }) {
  /** @type {Map<string, TrechoFundido>} */
  const fundidos = new Map();

  const somar = (lista, peso, chave) => {
    lista.forEach((candidato, indice) => {
      const posicao = indice + 1;
      const atual = fundidos.get(candidato.trechoId) ?? {
        ...candidato,
        pontuacao: 0,
        posicaoNoVetor: null,
        posicaoNoTexto: null,
        similaridade: null,
        pareceTabelaDePreco: pareceTabelaDePreco(candidato.texto),
        tokens: 0,
      };

      atual.pontuacao += peso / (FUSAO.K + posicao);
      atual[chave] = posicao;

      if (typeof candidato.similaridade === 'number') {
        atual.similaridade = arredondar(candidato.similaridade);
      }

      fundidos.set(candidato.trechoId, atual);
    });
  };

  somar(porVetor, FUSAO.PESO_VETOR, 'posicaoNoVetor');
  somar(porTexto, FUSAO.PESO_TEXTO, 'posicaoNoTexto');

  const posicao = (valor) => valor ?? Number.POSITIVE_INFINITY;

  return [...fundidos.values()]
    .map((trecho) => {
      const preferido = CATEGORIAS_PREFERIDAS.includes(/** @type {any} */ (trecho.categoria));
      const fator =
        (preferido ? FUSAO.FATOR_CATEGORIA_PREFERIDA : 1) *
        (trecho.pareceTabelaDePreco ? FUSAO.FATOR_TABELA_DE_PRECO : 1);

      return { ...trecho, pontuacao: trecho.pontuacao * fator };
    })
    .sort(
      (a, b) =>
        b.pontuacao - a.pontuacao ||
        posicao(a.posicaoNoVetor) - posicao(b.posicaoNoVetor) ||
        posicao(a.posicaoNoTexto) - posicao(b.posicaoNoTexto) ||
        a.trechoId.localeCompare(b.trechoId),
    )
    .map((trecho) => ({ ...trecho, pontuacao: arredondar(trecho.pontuacao) }));
}

/**
 * Os cortes do bloco: no máximo `limite` trechos, cada um até `CARACTERES_POR_TRECHO` (corta na
 * última palavra inteira, com reticências) e o total até `TOKENS_MAXIMOS` (o trecho que estoura
 * não entra; os seguintes também não, para a ordem do ranking valer).
 *
 * @param {TrechoFundido[]} fundidos  na ordem do ranking
 * @param {{ limite?: number }} [opcoes]
 * @returns {TrechoFundido[]}
 */
export function cortarParaOPrompt(fundidos, { limite = BLOCO.TRECHOS } = {}) {
  /** @type {TrechoFundido[]} */
  const escolhidos = [];
  let total = 0;

  for (const trecho of fundidos.slice(0, limite)) {
    const texto = cortarTexto(trecho.texto);
    const tokens = tokensEstimados(texto);

    if (total + tokens > BLOCO.TOKENS_MAXIMOS) {
      break;
    }

    total += tokens;
    escolhidos.push({ ...trecho, texto, tokens });
  }

  return escolhidos;
}

/** @param {string} texto */
function cortarTexto(texto) {
  const limpo = texto.trim();

  if (limpo.length <= BLOCO.CARACTERES_POR_TRECHO) {
    return limpo;
  }

  const cortado = limpo.slice(0, BLOCO.CARACTERES_POR_TRECHO);
  const ultimoEspaco = cortado.lastIndexOf(' ');

  return `${(ultimoEspaco > 0 ? cortado.slice(0, ultimoEspaco) : cortado).trimEnd()}…`;
}
