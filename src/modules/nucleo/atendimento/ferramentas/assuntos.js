/**
 * @file Controles por assunto da autonomia do bot (S3-A07, SOM-04): "Informar preço" e "Aplicar
 * desconto" ganham nível próprio na tela Autonomia, guardado na mesma tabela das ferramentas
 * (`ferramentas_config`, com o mesmo histórico). Não são ferramentas que o modelo pede: valem
 * sobre a mensagem do cliente, o texto da resposta e as ferramentas cujo pedido toca o assunto
 * (ex.: `montar_orcamento` com desconto). Sem escolha do dono, tudo vale como antes. Funções puras.
 */
import { descontosEmPercentual, valoresEmReais } from '../bot/vendas/preco.js';
import { AUTONOMIAS } from './constants.js';

/**
 * Regras (S3-A07):
 *
 * - Informar preço: "Faz sozinho" (o padrão) segue a política de preço do catálogo, como antes
 *   (S2-AJ02: mostrar, só depois do diagnóstico ou ocultar, item a item). "Bloqueado": se o
 *   cliente pergunta preço ou a resposta cita um valor em reais, o bot não responde e passa a
 *   conversa para a equipe. Não há "Nunca faz" nem "Pede aprovação": esconder o preço de um item
 *   já é a política "ocultar" do catálogo.
 * - Aplicar desconto: o padrão vale como antes: desconto só até o teto que o dono definiu (sem
 *   teto, nenhum desconto sai sozinho e o do orçamento pede a aprovação do dono). "Faz sozinho"
 *   escolhido exige teto. "Pede minha aprovação": o texto nunca promete desconto e o orçamento
 *   com desconto sempre pede aprovação. "Nunca faz": o texto nunca promete desconto e o orçamento
 *   com desconto é recusado. "Bloqueado": cliente pedindo desconto, resposta oferecendo desconto
 *   ou orçamento com desconto passam a conversa para a equipe.
 * - Só restringem: o assunto nunca dá a uma ferramenta mais autonomia do que ela tem.
 */

export const ASSUNTOS = Object.freeze({
  INFORMAR_PRECO: 'informar_preco',
  APLICAR_DESCONTO: 'aplicar_desconto',
});

const A = AUTONOMIAS;

/**
 * Os assuntos, na ordem da tela, com os níveis que cada um aceita e se "Faz sozinho" exige o teto
 * de desconto.
 */
export const DEFINICOES_DOS_ASSUNTOS = Object.freeze([
  Object.freeze({
    nome: ASSUNTOS.INFORMAR_PRECO,
    niveis: Object.freeze([A.AUTONOMO, A.BLOQUEADO]),
    exigeTeto: false,
  }),
  Object.freeze({
    nome: ASSUNTOS.APLICAR_DESCONTO,
    niveis: Object.freeze([A.AUTONOMO, A.SOMBRA, A.BLOQUEADO, A.DESLIGADO]),
    exigeTeto: true,
  }),
]);

/** @param {string} nome */
export function obterAssunto(nome) {
  return DEFINICOES_DOS_ASSUNTOS.find((assunto) => assunto.nome === nome) ?? null;
}

/**
 * O nível que vale para o assunto: o que o dono escolheu ou, sem escolha (ou valor que o assunto
 * não aceita), `autonomo`, que é o comportamento de antes do S3-A07.
 *
 * @param {Map<string, string> | null | undefined} autonomias
 * @param {string} nome
 */
export function autonomiaDoAssunto(autonomias, nome) {
  const valor = autonomias?.get?.(nome);
  const assunto = obterAssunto(nome);

  return assunto && typeof valor === 'string' && assunto.niveis.includes(valor)
    ? valor
    : A.AUTONOMO;
}

/**
 * O teto de desconto que vale para o texto da resposta: o do dono só com "Aplicar desconto" em
 * "Faz sozinho" (ou sem escolha); nos outros níveis, nenhum (`null` = nenhum desconto sai).
 * `undefined` (sem a porta do teto) continua `undefined`: a checagem não roda, como antes.
 *
 * @template T
 * @param {T} teto
 * @param {Map<string, string> | null | undefined} autonomias
 * @returns {T | null}
 */
export function tetoParaOTexto(teto, autonomias) {
  if (teto === undefined) {
    return teto;
  }

  return autonomiaDoAssunto(autonomias, ASSUNTOS.APLICAR_DESCONTO) === A.AUTONOMO ? teto : null;
}

/** @param {string | null | undefined} texto */
function normalizar(texto) {
  return String(texto ?? '')
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase();
}

/**
 * Pedidos do cliente por assunto, no texto sem acento e em minúsculas. Só valem com o assunto em
 * "Bloqueado" (o falso positivo leva a conversa à equipe, nunca a uma ação do bot).
 */
const PEDIDOS_DO_CLIENTE = Object.freeze({
  [ASSUNTOS.INFORMAR_PRECO]: Object.freeze([
    /\bquanto\s+(?:custa|custam|e|sai|saem|fica|ficam|cobra|cobram|vale|valem|ta|esta|seria)\b/u,
    /\b(?:preco|precos|valor|valores|tabela de precos?)\b/u,
  ]),
  [ASSUNTOS.APLICAR_DESCONTO]: Object.freeze([
    /\b(?:desconto|descontos|descontinho|abatimento|cupom)\b/u,
    /\b(?:faz|faria|fazer|fecha|fecharia|deixa|deixaria)\s+(?:por\s+(?:r\$\s*)?\d|por\s+menos\b|mais barato\b|um precinho\b)/u,
    /\b(?:baixar|abaixar|abaixa|baixa|melhorar|melhora|negociar|negocia)\s+(?:o|esse|este|um pouco o)?\s*(?:preco|valor)\b/u,
  ]),
});

/** A resposta oferece ou fala de desconto (o percentual ou a palavra). */
const DESCONTO_NA_RESPOSTA = /\b(?:desconto|descontos|descontinho|abatimento|cupom)\b/u;

/**
 * Os assuntos em "Bloqueado" que a mensagem do cliente pede (antes da IA).
 *
 * @param {Map<string, string> | null | undefined} autonomias
 * @param {string | null | undefined} texto
 * @returns {string[]}
 */
export function assuntosPedidosPeloCliente(autonomias, texto) {
  const limpo = normalizar(texto);

  if (!limpo) {
    return [];
  }

  return DEFINICOES_DOS_ASSUNTOS.filter(
    ({ nome }) =>
      autonomiaDoAssunto(autonomias, nome) === A.BLOQUEADO &&
      PEDIDOS_DO_CLIENTE[nome].some((padrao) => padrao.test(limpo)),
  ).map(({ nome }) => nome);
}

/**
 * Os assuntos em "Bloqueado" que o texto da resposta tocaria: valor em reais (preço) ou desconto.
 *
 * @param {Map<string, string> | null | undefined} autonomias
 * @param {string | null | undefined} resposta
 * @returns {string[]}
 */
export function assuntosNaResposta(autonomias, resposta) {
  if (!resposta) {
    return [];
  }

  const tocados = [];

  if (
    autonomiaDoAssunto(autonomias, ASSUNTOS.INFORMAR_PRECO) === A.BLOQUEADO &&
    valoresEmReais(resposta).length > 0
  ) {
    tocados.push(ASSUNTOS.INFORMAR_PRECO);
  }

  if (
    autonomiaDoAssunto(autonomias, ASSUNTOS.APLICAR_DESCONTO) === A.BLOQUEADO &&
    (descontosEmPercentual(resposta).length > 0 || DESCONTO_NA_RESPOSTA.test(normalizar(resposta)))
  ) {
    tocados.push(ASSUNTOS.APLICAR_DESCONTO);
  }

  return tocados;
}

/**
 * Os assuntos que um pedido de ferramenta toca, pela própria definição (`assuntos`). A entrada
 * pode não ter passado pelo schema ainda: erro vale como nenhum assunto.
 *
 * @param {{ assuntos?: (entrada: any) => string[] } | null | undefined} ferramenta
 * @param {unknown} entrada
 * @returns {string[]}
 */
export function assuntosDoPedido(ferramenta, entrada) {
  if (typeof ferramenta?.assuntos !== 'function') {
    return [];
  }

  try {
    const lidos = ferramenta.assuntos(entrada ?? {});

    return Array.isArray(lidos) ? lidos.filter((nome) => obterAssunto(nome)) : [];
  } catch {
    return [];
  }
}

/**
 * O nível que um pedido de ferramenta pode ter pelos assuntos que toca: o menor deles (ou
 * `autonomo` sem assunto). Quem chama compara com o nível da própria ferramenta.
 *
 * @param {Map<string, string> | null | undefined} autonomias
 * @param {string[]} assuntos
 * @returns {{ bloqueado: boolean, desligado: boolean, sombra: boolean }}
 */
export function limiteDosAssuntos(autonomias, assuntos) {
  const niveis = assuntos.map((nome) => autonomiaDoAssunto(autonomias, nome));

  return {
    bloqueado: niveis.includes(A.BLOQUEADO),
    desligado: niveis.includes(A.DESLIGADO),
    sombra: niveis.includes(A.SOMBRA),
  };
}

/**
 * As ações em "Bloqueado" que os pedidos de ferramenta da resposta tocam: a ferramenta em si ou um
 * assunto dela (ex.: o desconto do orçamento). Nome que não é ferramenta registrada fica de fora.
 *
 * @param {{
 *   autonomias: Map<string, string> | null | undefined,
 *   pedidos: { nome: unknown, entrada: unknown }[],
 *   obter: (nome: string) => any,
 * }} entrada
 * @returns {string[]}
 */
export function acoesBloqueadasNosPedidos({ autonomias, pedidos, obter }) {
  const acoes = [];

  for (const pedido of pedidos ?? []) {
    const ferramenta = typeof pedido?.nome === 'string' ? obter(pedido.nome) : null;

    if (!ferramenta) {
      continue;
    }

    if (autonomias?.get?.(ferramenta.nome) === A.BLOQUEADO) {
      acoes.push(ferramenta.nome);
    }

    for (const assunto of assuntosDoPedido(ferramenta, pedido.entrada)) {
      if (autonomiaDoAssunto(autonomias, assunto) === A.BLOQUEADO) {
        acoes.push(assunto);
      }
    }
  }

  return [...new Set(acoes)];
}

/** De onde veio o bloqueio, na auditoria da rodada. */
export const ORIGENS_DO_BLOQUEIO = Object.freeze({
  CLIENTE: 'pedido_do_cliente',
  RESPOSTA: 'resposta',
  FERRAMENTA: 'ferramenta',
});
