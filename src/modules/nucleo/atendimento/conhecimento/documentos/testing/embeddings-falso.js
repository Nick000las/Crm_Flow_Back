/**
 * @file Provedor de embeddings falso e determinístico, só para testes (nenhuma chamada de rede):
 * saco de palavras com hash em 1.536 dimensões, normalizado. Textos com as mesmas palavras dão
 * vetores próximos, o que permite testar a busca por similaridade.
 */
import { EMBEDDINGS } from '../constants.js';

const FNV_INICIO = 0x811c9dc5;
const FNV_PRIMO = 0x01000193;
const BIT_DO_SINAL = 0x80000000;
const CARACTERES_POR_TOKEN = 4;

/** @param {string} palavra */
function hash(palavra) {
  let valor = FNV_INICIO;

  for (const caractere of palavra) {
    valor = Math.imul(valor ^ caractere.codePointAt(0), FNV_PRIMO) >>> 0;
  }

  return valor;
}

/**
 * Vetor de 1.536 dimensões, norma 1, do texto.
 *
 * @param {string} texto
 * @returns {number[]}
 */
export function vetorFalso(texto) {
  const vetor = new Array(EMBEDDINGS.DIMENSOES).fill(0);
  const palavras = texto
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .match(/[a-z0-9]+/g) ?? ['vazio'];

  for (const palavra of palavras) {
    const valor = hash(palavra);

    vetor[valor % EMBEDDINGS.DIMENSOES] += valor & BIT_DO_SINAL ? -1 : 1;
  }

  const norma = Math.hypot(...vetor) || 1;

  return vetor.map((componente) => componente / norma);
}

/**
 * O provedor injetável em `gerarEmbeddingsIA({ ... }, { provedor })`. `falharCom(erro, vezes)`
 * faz as próximas chamadas lançarem; `chamadas` guarda quantos textos cada chamada levou.
 */
export function criarProvedorDeEmbeddingsFalso() {
  /** @type {number[]} */
  const chamadas = [];
  /** @type {{ erro: Error, vezes: number } | null} */
  let falha = null;

  return {
    chamadas,
    /** @param {Error} erro @param {number} [vezes] */
    falharCom(erro, vezes = Number.POSITIVE_INFINITY) {
      falha = { erro, vezes };
    },
    /** @param {{ textos: string[] }} pedido */
    async gerarEmbeddings({ textos }) {
      chamadas.push(textos.length);

      if (falha && falha.vezes > 0) {
        falha.vezes -= 1;

        throw falha.erro;
      }

      return {
        vetores: textos.map(vetorFalso),
        tokens: textos.reduce(
          (total, texto) => total + Math.ceil(texto.length / CARACTERES_POR_TOKEN),
          0,
        ),
        usageAusente: false,
      };
    },
  };
}
