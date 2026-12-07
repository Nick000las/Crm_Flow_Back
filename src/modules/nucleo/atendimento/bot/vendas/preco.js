/**
 * @file Regra de preço do bot (S1-C10, VEN-04), conferida no texto de saída: todo valor em
 * reais que a resposta cita tem de estar no catálogo (com "a partir de" quando o catálogo diz)
 * ou já estar na base do negócio ou na fala do cliente. Funções puras.
 */
import { LIMITES_DE_VENDAS, PADROES_DE_PRECO } from './constants.js';

const CENTAVOS_POR_REAL = 100;
const MILHAR = /^\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?$/u;
const A_PARTIR_DE = /a\s+partir\s+d[eo]/iu;

/**
 * @typedef {{ centavos: number, indice: number }} ValorCitado
 * @typedef {{ preco: { centavos: number, aPartirDe: boolean } | null }} ItemComPreco
 * @typedef {{ centavos: number, motivo: 'fora_do_catalogo' | 'sem_a_partir_de' }} PrecoProibido
 */

/** @param {string} numero  `1.234,56`, `99,90`, `99.90` ou `120` */
function emCentavos(numero) {
  const normalizado = MILHAR.test(numero)
    ? numero.replaceAll('.', '').replace(',', '.')
    : numero.replace(',', '.');
  const reais = Number(normalizado);

  return Number.isFinite(reais) ? Math.round(reais * CENTAVOS_POR_REAL) : null;
}

/**
 * Os valores em reais citados no texto (`R$ 99,90`, `R$1.200`, `150 reais`), com a posição.
 *
 * @param {string | null | undefined} texto
 * @returns {ValorCitado[]}
 */
export function valoresEmReais(texto) {
  if (!texto) {
    return [];
  }

  /** @type {ValorCitado[]} */
  const valores = [];

  for (const padrao of PADROES_DE_PRECO) {
    for (const achado of texto.matchAll(padrao)) {
      const centavos = emCentavos(achado[1]);

      if (centavos !== null) {
        valores.push({ centavos, indice: achado.index ?? 0 });
      }
    }
  }

  return valores;
}

/**
 * Os textos que autorizam um valor além do catálogo: a base do negócio (instruções, FAQ e
 * dados fixos, que o dono escreveu) e o que o próprio cliente disse (repetir o orçamento dele
 * não é prometer preço).
 *
 * @param {{ instrucoes?: string, faq?: { pergunta: string, resposta: string }[],
 *   dadosFixos?: { rotulo: string, valor: string }[] }} contexto
 * @param {{ direcao: string, texto: string | null }[]} historico
 * @returns {string[]}
 */
export function textosQueAutorizamPreco(contexto, historico) {
  return [
    contexto.instrucoes ?? '',
    ...(contexto.faq ?? []).flatMap((item) => [item.pergunta, item.resposta]),
    ...(contexto.dadosFixos ?? []).map((dado) => dado.valor),
    ...historico.filter((m) => m.direcao === 'entrada').map((m) => m.texto ?? ''),
  ];
}

/**
 * Os valores da resposta que quebram a regra de preço. Vazio = a resposta pode sair.
 * - Valor que não está no catálogo nem nos textos autorizados: `fora_do_catalogo` (inclui
 *   total, parcela e desconto calculados pelo modelo).
 * - Valor que só bate com item "a partir de" e não tem "a partir de" logo antes:
 *   `sem_a_partir_de`.
 *
 * @param {string | null} resposta
 * @param {{ catalogo: ItemComPreco[], autorizados: string[] }} base
 * @returns {PrecoProibido[]}
 */
export function precosProibidos(resposta, { catalogo, autorizados }) {
  const citados = valoresEmReais(resposta);

  if (citados.length === 0) {
    return [];
  }

  const daBase = new Set(autorizados.flatMap(valoresEmReais).map((v) => v.centavos));
  const fixos = new Set();
  const aPartirDe = new Set();

  for (const item of catalogo) {
    if (item.preco) {
      (item.preco.aPartirDe ? aPartirDe : fixos).add(item.preco.centavos);
    }
  }

  /** @type {PrecoProibido[]} */
  const proibidos = [];

  for (const { centavos, indice } of citados) {
    if (daBase.has(centavos) || fixos.has(centavos)) {
      continue;
    }

    if (!aPartirDe.has(centavos)) {
      proibidos.push({ centavos, motivo: 'fora_do_catalogo' });

      continue;
    }

    const antes = /** @type {string} */ (resposta).slice(
      Math.max(0, indice - LIMITES_DE_VENDAS.JANELA_DO_A_PARTIR_DE),
      indice,
    );

    if (!A_PARTIR_DE.test(antes)) {
      proibidos.push({ centavos, motivo: 'sem_a_partir_de' });
    }
  }

  return proibidos;
}
