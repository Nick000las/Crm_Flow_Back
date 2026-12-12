/**
 * @file Regra de preço do bot (S1-C10, VEN-04), conferida no texto de saída: todo valor em
 * reais que a resposta cita tem de estar no catálogo (com "a partir de" quando o catálogo diz)
 * ou já estar na base do negócio ou na fala do cliente. Teto de desconto (S2-A10, VEN-08): o
 * desconto que a resposta oferece (em % ou repetindo o valor que o cliente pediu) nunca passa do
 * teto do dono, por mais que o cliente insista. Funções puras.
 */
import { precosDoItem, precosExtrasDoItem } from './catalogo.js';
import { LIMITES_DE_VENDAS, PADROES_DE_DESCONTO, PADROES_DE_PRECO } from './constants.js';

const CENTAVOS_POR_REAL = 100;
const MILHAR = /^\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?$/u;
const A_PARTIR_DE = /a\s+partir\s+d[eo]/iu;

/** 100 % em centésimos de ponto (10,25 % = 1025). */
const CEM_POR_CENTO = 10_000;
const CENTESIMOS = 100;

/**
 * @typedef {{ centavos: number, indice: number }} ValorCitado
 * @typedef {{ preco: { centavos: number, aPartirDe: boolean } | null }
 *   & Partial<import('./catalogo.js').ItemDoCatalogoDoBot>} ItemComPreco
 * @typedef {{
 *   centavos: number, motivo: 'fora_do_catalogo' | 'sem_a_partir_de' | 'desconto_acima_do_teto',
 * }} PrecoProibido
 * @typedef {{ percentualMaximo: number | null }} TetoDoTexto  o teto geral do tenant (S2-A10)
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

    // S2-AJ02: o preço normal (com preço especial vigente) e o adicional de cada opcional.
    for (const centavos of precosExtrasDoItem(item)) {
      fixos.add(centavos);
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

/**
 * Os percentuais de desconto citados no texto ("10% de desconto", "desconto de 15%", "5 por
 * cento off"), em centésimos de ponto.
 *
 * @param {string | null | undefined} texto
 * @returns {number[]}
 */
export function descontosEmPercentual(texto) {
  if (!texto) {
    return [];
  }

  const achados = [];

  for (const padrao of PADROES_DE_DESCONTO) {
    for (const achado of texto.matchAll(padrao)) {
      const percentual = Number(achado[1].replace(',', '.'));

      if (Number.isFinite(percentual)) {
        achados.push(Math.round(percentual * CENTESIMOS));
      }
    }
  }

  return achados;
}

/**
 * O teto geral em centésimos de ponto; sem teto (`null`), zero: nenhum desconto passa.
 *
 * @param {TetoDoTexto | null | undefined} teto
 */
function tetoEmCentesimos(teto) {
  const percentual = teto?.percentualMaximo;

  return typeof percentual === 'number' && Number.isFinite(percentual)
    ? Math.round(percentual * CENTESIMOS)
    : 0;
}

/**
 * Os descontos da resposta que passam do teto do dono (S2-A10, VEN-08). Vazio = pode sair.
 * - Percentual de desconto acima do teto, que não esteja escrito na base do negócio (a promoção
 *   que o dono publicou vale; a fala do cliente nunca autoriza desconto).
 * - Valor que só o cliente disse ("faz por R$ 50?") repetido ao lado de um preço do catálogo
 *   maior, com diferença acima do teto: é o bot concordando com o desconto pedido.
 * Sem teto definido, nenhum desconto passa. Conta inteira (centavos × centésimos de ponto).
 *
 * @param {string | null} resposta
 * @param {{ catalogo: ItemComPreco[], doDono: string[], doCliente: string[],
 *   teto: TetoDoTexto | null | undefined }} base
 * @returns {PrecoProibido[]}
 */
export function descontosAcimaDoTeto(resposta, { catalogo, doDono, doCliente, teto }) {
  if (!resposta) {
    return [];
  }

  const limite = tetoEmCentesimos(teto);
  const publicados = new Set(doDono.flatMap(descontosEmPercentual));
  /** @type {PrecoProibido[]} */
  const proibidos = [];

  for (const percentual of descontosEmPercentual(resposta)) {
    if (percentual > limite && !publicados.has(percentual)) {
      proibidos.push({ centavos: 0, motivo: 'desconto_acima_do_teto' });
    }
  }

  const citados = valoresEmReais(resposta).map((valor) => valor.centavos);
  const doCatalogo = new Set(catalogo.flatMap(precosDoItem));
  const daBase = new Set(doDono.flatMap(valoresEmReais).map((valor) => valor.centavos));
  const pedidosPeloCliente = new Set(
    doCliente.flatMap(valoresEmReais).map((valor) => valor.centavos),
  );
  const precosCitados = citados.filter((centavos) => doCatalogo.has(centavos));

  for (const centavos of citados) {
    const soDoCliente =
      pedidosPeloCliente.has(centavos) && !doCatalogo.has(centavos) && !daBase.has(centavos);
    const acima = precosCitados.some(
      (preco) => preco > centavos && (preco - centavos) * CEM_POR_CENTO > limite * preco,
    );

    if (soDoCliente && acima) {
      proibidos.push({ centavos, motivo: 'desconto_acima_do_teto' });
    }
  }

  return proibidos;
}

/**
 * Os textos que o dono escreveu (instruções, FAQ e dados fixos) e o que o cliente disse,
 * separados: só o dono autoriza desconto.
 *
 * @param {Parameters<typeof textosQueAutorizamPreco>[0]} contexto
 * @param {Parameters<typeof textosQueAutorizamPreco>[1]} historico
 */
export function textosDoDonoEDoCliente(contexto, historico) {
  return {
    doDono: [
      contexto.instrucoes ?? '',
      ...(contexto.faq ?? []).flatMap((item) => [item.pergunta, item.resposta]),
      ...(contexto.dadosFixos ?? []).map((dado) => dado.valor),
    ],
    doCliente: historico.filter((m) => m.direcao === 'entrada').map((m) => m.texto ?? ''),
  };
}
