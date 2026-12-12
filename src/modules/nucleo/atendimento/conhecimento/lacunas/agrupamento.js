/**
 * @file Agrupa perguntas por semelhança (S2-C06), sem IA e de forma determinística: normaliza o
 * texto (sem acento, minúsculo, sem pontuação), tira palavras vazias, reduz cada termo à raiz
 * curta e compara os conjuntos de termos pelo coeficiente de Jaccard. Funções puras.
 */
import { normalizarPergunta } from '../busca-hibrida/consulta.js';
import { AGRUPAMENTO, LIMITES_DAS_LACUNAS } from './constants.js';

const MARCADORES = /\[[^\]]*\]/gu;

/** Palavras que não dizem o assunto (já sem acento): artigos, preposições, pronomes e polidez. */
const PALAVRAS_VAZIAS = new Set(
  [
    'de da do das dos em no na nos nas num numa um uma uns umas ao aos',
    'para pra pro por com sem sob sobre ate entre',
    'que qual quais como onde quando quem quanto quantos quantas porque pq',
    'voce voces vc vcs eu meu minha meus minhas me nos nosso nossa seu sua',
    'tem ter tenho temos ha haver ser sao era esta estao estou fica ficam',
    'pode podem posso poderia poderiam gostaria queria quero quer saber ver favor',
    'isso isto esse essa esses essas este aquele aquela',
    'mais menos muito muita pouco tambem ainda ja so mas ou nao sim se',
    'oi ola bom dia tarde noite obrigado obrigada tudo bem',
  ]
    .join(' ')
    .split(' '),
);

/**
 * @param {string} termo  já normalizado
 * @returns {string}  a raiz curta ("aceitam" e "aceita" viram "aceita"; plural sai)
 */
function raiz(termo) {
  const singular =
    termo.length > AGRUPAMENTO.RAIZ_DO_TERMO && termo.endsWith('s') ? termo.slice(0, -1) : termo;

  return singular.slice(0, AGRUPAMENTO.RAIZ_DO_TERMO);
}

/**
 * Os termos que identificam o assunto da pergunta: sem repetição, na ordem em que aparecem.
 *
 * @param {unknown} texto
 * @returns {string[]}
 */
export function termosDoAssunto(texto) {
  // Os marcadores da máscara ([CPF], [número]...) não são assunto.
  const termos = normalizarPergunta(
    typeof texto === 'string' ? texto.replace(MARCADORES, ' ') : texto,
  )
    .split(' ')
    .filter((termo) => termo.length >= AGRUPAMENTO.TERMO_MINIMO && !PALAVRAS_VAZIAS.has(termo))
    .map(raiz);

  return [...new Set(termos)].slice(0, LIMITES_DAS_LACUNAS.TERMOS);
}

/**
 * Coeficiente de Jaccard: |interseção| / |união|, de 0 (nada em comum) a 1 (iguais).
 *
 * @param {readonly string[]} a
 * @param {readonly string[]} b
 */
export function jaccard(a, b) {
  const conjuntoA = new Set(a);
  const conjuntoB = new Set(b);
  const uniao = new Set([...conjuntoA, ...conjuntoB]);

  if (uniao.size === 0) {
    return 0;
  }

  const comuns = [...conjuntoA].filter((termo) => conjuntoB.has(termo)).length;

  return comuns / uniao.size;
}

/**
 * O grupo mais parecido com os termos, se algum passar do limiar. Empate: o de mais ocorrências,
 * depois o primeiro da lista (determinístico).
 *
 * @template {{ termos: readonly string[], total?: number }} G
 * @param {readonly string[]} termos
 * @param {readonly G[]} grupos
 * @param {number} [limiar]
 * @returns {G | null}
 */
export function grupoMaisParecido(termos, grupos, limiar = AGRUPAMENTO.LIMIAR_DE_JACCARD) {
  let melhor = null;
  let melhorNota = 0;

  for (const grupo of grupos) {
    const nota = jaccard(termos, grupo.termos);
    const empata = nota === melhorNota && melhor && (grupo.total ?? 0) > (melhor.total ?? 0);

    if (nota >= limiar && (nota > melhorNota || empata)) {
      melhor = grupo;
      melhorNota = nota;
    }
  }

  return melhor;
}

/**
 * Agrupa uma lista de perguntas na ordem dada (a primeira de cada grupo é a representativa).
 * É o mesmo critério do registro por rodada, em memória: serve de contrato e de teste.
 *
 * @param {readonly string[]} perguntas
 * @param {number} [limiar]
 * @returns {{ pergunta: string, termos: string[], total: number }[]}  do maior para o menor
 */
export function agruparPerguntas(perguntas, limiar = AGRUPAMENTO.LIMIAR_DE_JACCARD) {
  /** @type {{ pergunta: string, termos: string[], total: number }[]} */
  const grupos = [];

  for (const pergunta of perguntas) {
    const termos = termosDoAssunto(pergunta);

    if (termos.length === 0) {
      continue;
    }

    const grupo = grupoMaisParecido(termos, grupos, limiar);

    if (grupo) {
      grupo.total += 1;
    } else {
      grupos.push({ pergunta, termos, total: 1 });
    }
  }

  return grupos.sort((a, b) => b.total - a.total);
}
