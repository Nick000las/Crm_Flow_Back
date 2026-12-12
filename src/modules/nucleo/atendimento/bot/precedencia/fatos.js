/**
 * @file Os fatos comerciais de um texto de fonte (S2-AJ08), em código e sem IA: valores em reais,
 * prazos e afirmações de composição ("incluso", "não incluso", "opcional"), cada um com o assunto
 * (as palavras em volta). É a "interface mínima combinada" com o S2-AJ09: `extrairAfirmacoes`
 * devolve `{ valores, prazos, inclusoes }` e REUSA os extratores da trava comercial
 * (`bot/trava-comercial/afirmacoes.js`); aqui só entram o assunto, a condição do valor e as
 * negativas que a trava não tem. Ponto de convergência: melhorar a extração lá melhora aqui.
 * Funções puras.
 */
import { normalizar } from '../regras/promessas.js';
import {
  afirmacoesNoTexto,
  frasesDoTexto,
  prazosNoTexto,
  valoresNoTexto,
} from '../trava-comercial/afirmacoes.js';
import { PALAVRAS_VAZIAS, PISTA_DE_PROIBICAO } from '../trava-comercial/constants.js';
import {
  LIMITES_DA_PRECEDENCIA as L,
  NEGATIVAS_DA_PRECEDENCIA,
  PALAVRAS_GENERICAS,
  PISTA_DE_CONDICAO,
  PISTA_DEPOIS_DO_VALOR,
  TIPOS_DE_AFIRMACAO as T,
} from './constants.js';

const PALAVRA = /[a-z]+/gu;
const NEGATIVA = 'negativa';
/** Caracteres depois do valor onde se procura "de desconto", "por mês". */
const DEPOIS_DO_VALOR = 16;

/**
 * @typedef {{ centavos: number, assunto: Set<string> }} ValorDaFonte
 * @typedef {{ minutos: number[], assunto: Set<string> }} PrazoDaFonte
 * @typedef {{ polaridade: string, termo: string, assunto: Set<string> }} InclusaoDaFonte
 * @typedef {{ valores: ValorDaFonte[], prazos: PrazoDaFonte[], inclusoes: InclusaoDaFonte[] }}
 *   AfirmacoesDaFonte
 *
 * Um fato de uma fonte. `ref` identifica a origem sem texto (`catalogo:<id>`, `faq:<id>`,
 * `documento:<doc>#<trecho>`). `nome`: palavras que TÊM de aparecer no outro fato para ser o mesmo
 * assunto (o nome do item do catálogo); sem nome, basta uma palavra de assunto em comum.
 * @typedef {{
 *   fonte: string, ref: string, tipo: string, assunto: Set<string>, nome: Set<string> | null,
 *   centavos?: number, minutos?: number[], polaridade?: string, termo?: string,
 * }} Fato
 */

/**
 * As palavras de assunto de um texto já normalizado: 3+ letras, cortadas no prefixo, sem as
 * vazias da trava e sem as genéricas de preço, prazo e composição.
 *
 * @param {string} texto
 * @returns {Set<string>}
 */
export function palavrasDoAssunto(texto) {
  const palavras = new Set();

  for (const [palavra] of String(texto ?? '').matchAll(PALAVRA)) {
    const prefixo = palavra.slice(0, L.PREFIXO_DA_PALAVRA);

    if (
      palavra.length >= L.LETRAS_DA_PALAVRA &&
      !PALAVRAS_VAZIAS.has(palavra) &&
      !PALAVRAS_GENERICAS.has(palavra) &&
      !PALAVRAS_GENERICAS.has(prefixo)
    ) {
      palavras.add(prefixo);
    }
  }

  return palavras;
}

/** @param {string} texto */
export const assuntoDoTexto = (texto) => palavrasDoAssunto(normalizar(String(texto ?? '')));

/**
 * O valor é condição, parcela ou desconto, não o preço do assunto ("acima de R$ 300", "3x de R$
 * 400", "R$ 20 de desconto").
 *
 * @param {string} frase
 * @param {{ inicio: number, fim: number }} valor
 */
function valorCondicional(frase, valor) {
  const antes = frase.slice(Math.max(0, valor.inicio - L.JANELA_DA_CONDICAO), valor.inicio);
  const depois = frase.slice(valor.fim, valor.fim + DEPOIS_DO_VALOR);

  return PISTA_DE_CONDICAO.test(antes) || PISTA_DEPOIS_DO_VALOR.test(depois);
}

/**
 * O trecho antes do fato a partir da última pausa (dois-pontos, vírgula, parêntese, travessão):
 * em "Tabela antiga: o Kit Pro custa R$ 900", o assunto do valor é "o Kit Pro custa".
 *
 * @param {string} antes
 */
function depoisDaUltimaPausa(antes) {
  const pausa = Math.max(...[':', ',', '(', ' - '].map((marca) => antes.lastIndexOf(marca)));

  return pausa === -1 ? antes : antes.slice(pausa + 1);
}

/**
 * As negativas próprias da precedência ("opcional", "não acompanha") numa frase.
 *
 * @param {string} frase
 * @returns {{ polaridade: string, termo: string }[]}
 */
function negativasExtras(frase) {
  return NEGATIVAS_DA_PRECEDENCIA.flatMap(({ termo, padrao }) =>
    [...frase.matchAll(padrao)].map(() => ({ polaridade: NEGATIVA, termo })),
  );
}

/**
 * A interface mínima combinada com o S2-AJ09: os valores, prazos e inclusões de um texto de
 * fonte, cada um com o assunto. Frase de pergunta e frase que proíbe ("nunca diga que o frete é
 * grátis") não afirmam nada. O texto é cortado em `CARACTERES_POR_TEXTO`.
 *
 * @param {string | null | undefined} bruto
 * @returns {AfirmacoesDaFonte}
 */
export function extrairAfirmacoes(bruto) {
  const texto = normalizar(String(bruto ?? '').slice(0, L.CARACTERES_POR_TEXTO));
  /** @type {AfirmacoesDaFonte} */
  const achadas = { valores: [], prazos: [], inclusoes: [] };

  for (const { texto: frase } of frasesDoTexto(texto)) {
    if (frase.trim().endsWith('?') || PISTA_DE_PROIBICAO.test(frase)) {
      continue;
    }

    /** @param {number} inicio @param {number} fim @param {number} depois */
    const assuntoEm = (inicio, fim, depois) =>
      palavrasDoAssunto(
        `${depoisDaUltimaPausa(frase.slice(Math.max(0, inicio - L.JANELA_ANTES_DO_FATO), inicio))}${frase.slice(inicio, fim + depois)}`,
      );

    for (const valor of valoresNoTexto(frase)) {
      if (!valorCondicional(frase, valor)) {
        achadas.valores.push({
          centavos: valor.centavos,
          assunto: assuntoEm(valor.inicio, valor.inicio, 0),
        });
      }
    }

    for (const prazo of prazosNoTexto(frase)) {
      achadas.prazos.push({
        minutos: prazo.minutos,
        assunto: assuntoEm(
          prazo.inicio,
          prazo.inicio + prazo.trecho.length,
          L.JANELA_DEPOIS_DO_PRAZO,
        ),
      });
    }

    // A composição usa o assunto da frase inteira (o extrator do AJ09 não devolve a posição).
    const daFrase = palavrasDoAssunto(frase);

    for (const { polaridade, termo } of [...afirmacoesNoTexto(frase), ...negativasExtras(frase)]) {
      achadas.inclusoes.push({ polaridade, termo, assunto: daFrase });
    }
  }

  return achadas;
}

/**
 * Os fatos de um texto de uma fonte.
 *
 * @param {{ fonte: string, ref: string, texto: string | null | undefined,
 *   nome?: Set<string> | null, assunto?: Set<string> }} entrada  `assunto`: palavras que valem
 *   para todos os fatos do texto (a pergunta da FAQ, o rótulo do dado fixo)
 * @returns {Fato[]}
 */
export function fatosDoTexto({ fonte, ref, texto, nome = null, assunto = new Set() }) {
  const { valores, prazos, inclusoes } = extrairAfirmacoes(texto);
  const comExtra = (proprio) => new Set([...proprio, ...assunto]);
  const base = { fonte, ref, nome: nome && nome.size > 0 ? nome : null };

  return [
    ...valores.map((valor) => ({
      ...base,
      tipo: T.PRECO,
      assunto: comExtra(valor.assunto),
      centavos: valor.centavos,
    })),
    ...prazos.map((prazo) => ({
      ...base,
      tipo: T.PRAZO,
      assunto: comExtra(prazo.assunto),
      minutos: prazo.minutos,
    })),
    ...inclusoes.map((inclusao) => ({
      ...base,
      tipo: T.COMPOSICAO,
      assunto: comExtra(inclusao.assunto),
      polaridade: inclusao.polaridade,
      termo: inclusao.termo,
    })),
  ];
}
