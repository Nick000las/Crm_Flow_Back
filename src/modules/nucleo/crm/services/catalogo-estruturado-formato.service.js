/**
 * @file Catálogo estruturado (S2-AJ02), a parte pura: a vigência do preço especial, o item no
 * formato do contrato (tela e C3) a partir da linha do banco, o recorte que o bot lê e os campos
 * que mudaram para a auditoria. Itens de antes da 0183 (sem as colunas novas) saem com os
 * padrões: é o leitor de compatibilidade.
 * @layer service
 */
import { INCLUSOES, MOEDA_DO_CATALOGO, POLITICAS_DE_PRECO, TIPOS_DE_ITEM } from '../constants.js';

/**
 * @typedef {{ nome: string, inclusao: 'incluso' | 'opcional' | 'nao_incluso',
 *   precoAdicionalCentavos: number | null, quantidade: number | null }} Componente
 * @typedef {{ texto: string, valor: number | null, unidade: 'dias' | 'horas' | null }} Prazo
 * @typedef {{ centavos: number, inicio: string | null, fim: string | null }} PrecoEspecial
 *
 * @typedef {object} ItemEstruturado
 * @property {string} id
 * @property {string} nome
 * @property {'produto' | 'servico'} tipo
 * @property {string | null} codigo
 * @property {string | null} categoria
 * @property {string | null} descricaoCurta
 * @property {string | null} descricao
 * @property {{ centavos: number, aPartirDe: boolean } | null} preco
 * @property {'BRL'} moeda
 * @property {string | null} unidade
 * @property {PrecoEspecial | null} precoEspecial
 * @property {{ centavos: number, aPartirDe: boolean, especial: boolean } | null} precoVigente
 * @property {Componente[]} composicao
 * @property {Prazo | null} prazo
 * @property {'mostrar' | 'apos_diagnostico' | 'ocultar'} politicaPreco
 * @property {string[]} midias  ids de arquivos da biblioteca enviável
 * @property {boolean} ativo
 * @property {boolean} arquivado
 * @property {string | null} arquivadoEm
 * @property {number} ordem
 * @property {number} versao
 * @property {string | null} atualizadoPor
 * @property {string} criadoEm
 * @property {string} atualizadoEm
 */

const VERSAO_INICIAL = 1;
const ORDEM_PADRAO = 0;

/** @param {Date | string | null | undefined} valor */
const emIso = (valor) => (valor ? new Date(valor).toISOString() : null);

/**
 * O preço especial vale agora? Sem início ou início <= agora, e sem fim ou fim > agora.
 *
 * @param {PrecoEspecial | null | undefined} especial
 * @param {Date} [agora]
 */
export function especialVigente(especial, agora = new Date()) {
  if (!especial) {
    return false;
  }

  const instante = agora.getTime();
  const comecou = !especial.inicio || Date.parse(especial.inicio) <= instante;
  const acabou =
    Boolean(especial.fim) && Date.parse(/** @type {string} */ (especial.fim)) <= instante;

  return comecou && !acabou;
}

/**
 * O preço que vale agora: o especial vigente ou o normal. `null` = sob consulta.
 *
 * @param {{ centavos: number, aPartirDe: boolean } | null} preco
 * @param {PrecoEspecial | null} especial
 * @param {Date} [agora]
 */
export function precoVigente(preco, especial, agora = new Date()) {
  if (!preco) {
    return null;
  }

  if (especialVigente(especial, agora)) {
    return {
      centavos: /** @type {PrecoEspecial} */ (especial).centavos,
      aPartirDe: false,
      especial: true,
    };
  }

  return { centavos: preco.centavos, aPartirDe: preco.aPartirDe, especial: false };
}

/**
 * A composição como veio do JSONB, só com os campos do contrato (o banco não valida o miolo).
 *
 * @param {unknown} valor
 * @returns {Componente[]}
 */
export function composicaoDaLinha(valor) {
  if (!Array.isArray(valor)) {
    return [];
  }

  return valor
    .filter((c) => c && typeof c.nome === 'string' && Object.values(INCLUSOES).includes(c.inclusao))
    .map((c) => ({
      nome: c.nome,
      inclusao: c.inclusao,
      precoAdicionalCentavos: Number.isInteger(c.precoAdicionalCentavos)
        ? c.precoAdicionalCentavos
        : null,
      quantidade: Number.isInteger(c.quantidade) ? c.quantidade : null,
    }));
}

/** @param {Record<string, any>} linha @returns {PrecoEspecial | null} */
function especialDaLinha(linha) {
  if (linha.preco_especial_centavos === null || linha.preco_especial_centavos === undefined) {
    return null;
  }

  return {
    centavos: linha.preco_especial_centavos,
    inicio: emIso(linha.preco_especial_inicio),
    fim: emIso(linha.preco_especial_fim),
  };
}

/** @param {Record<string, any>} linha @returns {Prazo | null} */
function prazoDaLinha(linha) {
  if (!linha.prazo_texto) {
    return null;
  }

  return {
    texto: linha.prazo_texto,
    valor: linha.prazo_valor ?? null,
    unidade: linha.prazo_unidade ?? null,
  };
}

/**
 * A linha do banco (com ou sem as colunas da 0183) no formato do contrato.
 *
 * @param {Record<string, any>} linha
 * @param {Date} [agora]
 * @returns {ItemEstruturado}
 */
export function formatarItemEstruturado(linha, agora = new Date()) {
  const preco =
    linha.preco_centavos === null || linha.preco_centavos === undefined
      ? null
      : { centavos: linha.preco_centavos, aPartirDe: Boolean(linha.a_partir_de) };
  const precoEspecial = especialDaLinha(linha);

  return {
    id: linha.id,
    nome: linha.nome,
    tipo: linha.tipo ?? TIPOS_DE_ITEM.PRODUTO,
    codigo: linha.codigo ?? null,
    categoria: linha.categoria ?? null,
    descricaoCurta: linha.descricao_curta ?? null,
    descricao: linha.descricao ?? null,
    preco,
    moeda: MOEDA_DO_CATALOGO,
    unidade: linha.unidade ?? null,
    precoEspecial,
    precoVigente: precoVigente(preco, precoEspecial, agora),
    composicao: composicaoDaLinha(linha.composicao),
    prazo: prazoDaLinha(linha),
    politicaPreco: linha.politica_preco ?? POLITICAS_DE_PRECO.MOSTRAR,
    midias: Array.isArray(linha.midias) ? linha.midias : [],
    ativo: Boolean(linha.ativo),
    arquivado: Boolean(linha.arquivado_em),
    arquivadoEm: emIso(linha.arquivado_em),
    ordem: linha.ordem ?? ORDEM_PADRAO,
    versao: linha.versao ?? VERSAO_INICIAL,
    atualizadoPor: linha.updated_by ?? null,
    criadoEm: /** @type {string} */ (emIso(linha.created_at)),
    atualizadoEm: /** @type {string} */ (emIso(linha.updated_at)),
  };
}

/**
 * O que o bot lê além do C3 v2 (`id`, `nome`, `descricao`, `preco`, `atualizadoEm`): só o que
 * está preenchido (economiza prompt). Com preço especial vigente, `preco` passa a ser o especial
 * e `precoCheio` o normal. Linha sem as colunas da 0183: objeto vazio.
 *
 * @param {Record<string, any>} linha
 * @param {Date} [agora]
 */
export function estruturaParaOBot(linha, agora = new Date()) {
  if (linha.versao === undefined) {
    return {};
  }

  const item = formatarItemEstruturado(linha, agora);
  /** @type {Record<string, unknown>} */
  const extra = { tipo: item.tipo };

  // "Ocultar": o valor nem chega ao bot (preço, preço cheio e adicional dos opcionais saem), o
  // que também o tira do que a trava de números autoriza. O item fica como "sob consulta".
  if (item.politicaPreco === POLITICAS_DE_PRECO.OCULTAR) {
    extra.politicaPreco = item.politicaPreco;
    extra.preco = null;

    return { ...extra, ...restoDoItemParaOBot(item, true) };
  }

  if (item.politicaPreco !== POLITICAS_DE_PRECO.MOSTRAR) {
    extra.politicaPreco = item.politicaPreco;
  }

  if (item.precoVigente?.especial && item.preco && item.precoEspecial) {
    extra.preco = { centavos: item.precoVigente.centavos, aPartirDe: false };
    extra.precoCheio = item.preco.centavos;
    extra.especialAte = item.precoEspecial.fim;
  }

  return { ...extra, ...restoDoItemParaOBot(item, false) };
}

/**
 * Categoria, descrição curta, unidade, prazo, composição e mídias, só o que está preenchido.
 * Com o preço oculto, o adicional dos opcionais também sai.
 *
 * @param {ItemEstruturado} item
 * @param {boolean} semValores
 */
function restoDoItemParaOBot(item, semValores) {
  /** @type {Record<string, unknown>} */
  const resto = {};

  for (const [chave, valor] of Object.entries({
    categoria: item.categoria,
    descricaoCurta: item.descricaoCurta,
    unidade: item.unidade,
    prazo: item.prazo,
  })) {
    if (valor !== null) {
      resto[chave] = valor;
    }
  }

  if (item.composicao.length > 0) {
    resto.composicao = semValores
      ? item.composicao.map((c) => ({ ...c, precoAdicionalCentavos: null }))
      : item.composicao;
  }

  if (item.midias.length > 0) {
    resto.midias = item.midias;
  }

  return resto;
}

/**
 * O corpo validado nas colunas do banco.
 *
 * @param {Record<string, any>} corpo  saída do `itemEstruturadoSchema`
 */
export function colunasDoCorpo(corpo) {
  return {
    nome: corpo.nome,
    tipo: corpo.tipo,
    codigo: corpo.codigo ?? null,
    categoria: corpo.categoria ?? null,
    descricaoCurta: corpo.descricaoCurta ?? null,
    descricao: corpo.descricao ?? null,
    precoCentavos: corpo.preco ? corpo.preco.centavos : null,
    aPartirDe: corpo.preco ? corpo.preco.aPartirDe : false,
    unidade: corpo.unidade ?? null,
    especialCentavos: corpo.precoEspecial ? corpo.precoEspecial.centavos : null,
    especialInicio: corpo.precoEspecial?.inicio ?? null,
    especialFim: corpo.precoEspecial?.fim ?? null,
    composicao: JSON.stringify(corpo.composicao ?? []),
    prazoTexto: corpo.prazo?.texto ?? null,
    prazoValor: corpo.prazo?.valor ?? null,
    prazoUnidade: corpo.prazo?.unidade ?? null,
    // `null` = não mexe (na criação o banco usa o padrão): ver o schema.
    politicaPreco: corpo.politicaPreco ?? null,
    midias: corpo.midias ?? null,
    ativo: corpo.ativo,
    ordem: corpo.ordem,
  };
}

const CAMPOS_COMPARADOS = Object.freeze([
  'nome',
  'tipo',
  'codigo',
  'categoria',
  'descricaoCurta',
  'descricao',
  'preco',
  'unidade',
  'precoEspecial',
  'composicao',
  'prazo',
  'politicaPreco',
  'midias',
  'ativo',
  'ordem',
]);

/**
 * Os nomes dos campos que mudaram (a auditoria guarda só os nomes, nunca valores).
 *
 * @param {ItemEstruturado | null} antes
 * @param {ItemEstruturado} depois
 * @returns {string[]}
 */
export function camposQueMudaram(antes, depois) {
  if (!antes) {
    return [];
  }

  return CAMPOS_COMPARADOS.filter(
    (campo) => JSON.stringify(antes[campo]) !== JSON.stringify(depois[campo]),
  );
}
