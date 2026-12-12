/**
 * @file Divisão do texto extraído em trechos com sobreposição: respeita parágrafos, quebra os
 * grandes por frase (e, se preciso, por palavra) e mantém cada trecho no teto de tokens.
 * Função pura, sem banco nem rede.
 */
import { DIVISAO } from './constants.js';

/**
 * @typedef {{ texto: string, pagina: number | null }} BlocoDeTexto
 * @typedef {{ posicao: number, texto: string, pagina: number | null, tokens: number }} Trecho
 * @typedef {{ texto: string, pagina: number | null, tokens: number }} Unidade
 */

const SEPARADOR_DE_PARAGRAFO = /\n\s*\n/;
const FIM_DE_FRASE = /(?<=[.!?;:])\s+/;
const JUNCAO = '\n\n';

/**
 * Tokens estimados pelo tamanho (≈ 4 caracteres por token em português). O número real do
 * provedor vai para o C6; este só dimensiona os trechos.
 *
 * @param {string} texto
 */
export function estimarTokens(texto) {
  return Math.max(1, Math.ceil(texto.length / DIVISAO.CARACTERES_POR_TOKEN));
}

/**
 * Corta por palavra em pedaços de até `maximo` tokens; palavra sozinha maior que isso é
 * cortada no meio.
 *
 * @param {string} texto
 * @param {number} maximo
 */
function cortarPorPalavra(texto, maximo) {
  const limite = maximo * DIVISAO.CARACTERES_POR_TOKEN;
  /** @type {string[]} */
  const pedacos = [];
  let atual = '';

  for (const palavra of texto.split(' ')) {
    for (let inicio = 0; inicio < Math.max(palavra.length, 1); inicio += limite) {
      const parte = palavra.slice(inicio, inicio + limite);
      const junto = atual ? `${atual} ${parte}` : parte;

      if (junto.length > limite && atual) {
        pedacos.push(atual);
        atual = parte;
      } else {
        atual = junto;
      }
    }
  }

  if (atual.trim()) {
    pedacos.push(atual);
  }

  return pedacos;
}

/**
 * Parágrafo grande vira frases; frase grande vira pedaços por palavra. As frases pequenas
 * voltam a se juntar até o teto, para não picar demais.
 *
 * @param {string} texto
 * @param {number} maximo
 */
function quebrarParagrafo(texto, maximo) {
  const partes = texto
    .split(FIM_DE_FRASE)
    .flatMap((frase) =>
      estimarTokens(frase) > maximo ? cortarPorPalavra(frase, maximo) : [frase],
    );
  /** @type {string[]} */
  const juntas = [];

  for (const parte of partes) {
    const ultima = juntas.at(-1);

    if (ultima !== undefined && estimarTokens(`${ultima} ${parte}`) <= maximo) {
      juntas[juntas.length - 1] = `${ultima} ${parte}`;
    } else {
      juntas.push(parte);
    }
  }

  return juntas;
}

/**
 * Unidades de texto (parágrafos ou partes deles), cada uma com até `maximo` tokens.
 *
 * @param {BlocoDeTexto[]} blocos
 * @param {number} maximo
 * @returns {Unidade[]}
 */
function unidades(blocos, maximo) {
  return blocos.flatMap(({ texto, pagina }) =>
    texto
      .split(SEPARADOR_DE_PARAGRAFO)
      .map((paragrafo) => paragrafo.replace(/\s+/g, ' ').trim())
      .filter(Boolean)
      .flatMap((paragrafo) =>
        estimarTokens(paragrafo) > maximo ? quebrarParagrafo(paragrafo, maximo) : [paragrafo],
      )
      .map((parte) => ({ texto: parte, pagina, tokens: estimarTokens(parte) })),
  );
}

/**
 * O fim do trecho anterior que abre o próximo: as últimas frases inteiras que cabem em
 * `sobreposicao` tokens; se nem a última cabe, as últimas palavras.
 *
 * @param {string} texto
 * @param {number} sobreposicao
 * @returns {string}
 */
function cauda(texto, sobreposicao) {
  if (sobreposicao <= 0) {
    return '';
  }

  const frases = texto.split(FIM_DE_FRASE);
  let resultado = '';

  for (let indice = frases.length - 1; indice >= 0; indice -= 1) {
    const candidato = resultado ? `${frases[indice]} ${resultado}` : frases[indice];

    if (estimarTokens(candidato) > sobreposicao) {
      break;
    }

    resultado = candidato;
  }

  if (resultado) {
    return resultado;
  }

  const palavras = texto.split(' ');
  const limite = sobreposicao * DIVISAO.CARACTERES_POR_TOKEN;

  for (let indice = palavras.length - 1; indice > 0; indice -= 1) {
    const candidato = resultado ? `${palavras[indice]} ${resultado}` : palavras[indice];

    if (candidato.length > limite) {
      break;
    }

    resultado = candidato;
  }

  return resultado;
}

/**
 * Divide em trechos de cerca de `alvo` tokens (nunca acima de `maximo`), juntando parágrafos
 * inteiros. Cada trecho, a partir do segundo, começa com o fim do anterior (até
 * `sobreposicao` tokens), para a resposta não perder o contexto na fronteira. A `pagina` é a
 * do primeiro parágrafo próprio do trecho.
 *
 * @param {BlocoDeTexto[]} blocos
 * @param {{ alvo?: number, maximo?: number, sobreposicao?: number }} [opcoes]
 * @returns {Trecho[]}
 */
export function dividirEmTrechos(
  blocos,
  {
    alvo = DIVISAO.ALVO_TOKENS,
    maximo = DIVISAO.MAXIMO_TOKENS,
    sobreposicao = DIVISAO.SOBREPOSICAO_TOKENS,
  } = {},
) {
  /** @type {Trecho[]} */
  const trechos = [];
  /** @type {Unidade[]} */
  let atual = [];
  let abertura = '';

  const fechar = () => {
    const corpo = atual.map(({ texto }) => texto).join(JUNCAO);
    const texto = abertura ? `${abertura}${JUNCAO}${corpo}` : corpo;

    trechos.push({
      posicao: trechos.length,
      texto,
      pagina: atual[0].pagina,
      tokens: estimarTokens(texto),
    });

    abertura = cauda(atual.at(-1)?.texto ?? '', sobreposicao);
    atual = [];
  };

  for (const unidade of unidades(blocos, maximo)) {
    const usados = atual.reduce((total, { tokens }) => total + tokens, 0);

    if (atual.length > 0 && usados + unidade.tokens > alvo) {
      fechar();
    }

    // A abertura só entra se couber com a unidade no teto.
    if (atual.length === 0 && abertura && estimarTokens(abertura) + unidade.tokens > maximo) {
      abertura = '';
    }

    atual.push(unidade);
  }

  if (atual.length > 0) {
    fechar();
  }

  return trechos;
}
