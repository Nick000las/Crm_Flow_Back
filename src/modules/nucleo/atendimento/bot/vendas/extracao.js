/**
 * @file Extração de dados para o CRM (S1-C04, ENT-14) e sinal de lead quente (S1-C10, VEN-09):
 * lê os campos extras do JSON do modelo e separa o que vai ao CRM do que fica para o
 * atendente. Funções puras: nada aqui grava.
 */
import { semCerca } from '#shared/text/sem-cerca.js';

import { LIMITES_DE_VENDAS, MOTIVOS_DA_PROPOSTA } from './constants.js';
import { tagsPropostas } from './tags.js';

/**
 * @typedef {{ chave: string, rotulo: string, tipo: string | null,
 *   opcoes: { chave: string, rotulo: string }[] | null }} CampoDaExtracao
 * @typedef {import('./tags.js').TagDoBot} TagDoBot
 * @typedef {{ dados: Record<string, unknown>, leadQuente: boolean, resumoDoLead: string | null,
 *   tags: string[] }} ExtrasDoModelo  `tags`: chaves das tags propostas (S1-B09)
 * @typedef {{ chave: string, rotulo: string, valor: unknown, motivo: string }} PendenciaLocal
 */

const SEM_EXTRAS = Object.freeze({ dados: {}, leadQuente: false, resumoDoLead: null, tags: [] });
const TIPOS_SO_DIGITOS = new Set(['telefone', 'cpf', 'cnpj', 'cep']);

/** @param {unknown} valor */
const ehObjeto = (valor) => typeof valor === 'object' && valor !== null && !Array.isArray(valor);

/**
 * A chave da opção pelo que o modelo escreveu (a chave ou o rótulo, sem diferenciar
 * maiúscula). Sem opção que case: o valor como veio (a gravação recusa).
 *
 * @param {CampoDaExtracao} campo
 * @param {string} valor
 */
function chaveDaOpcao(campo, valor) {
  const procurado = valor.trim().toLowerCase();
  const opcao = campo.opcoes?.find(
    (item) => item.chave.toLowerCase() === procurado || item.rotulo.toLowerCase() === procurado,
  );

  return opcao ? opcao.chave : valor.trim();
}

/**
 * Valor que vale propor: texto não vazio e curto, número finito, booleano ou lista de textos.
 * Seleção vira a chave da opção. Qualquer outra coisa: `undefined` (descartado).
 *
 * @param {CampoDaExtracao} campo
 * @param {unknown} valor
 */
function valorProposto(campo, valor) {
  if (typeof valor === 'string') {
    const texto = valor.trim();

    if (!texto || texto.length > LIMITES_DE_VENDAS.CARACTERES_POR_VALOR) {
      return undefined;
    }

    return campo.opcoes ? chaveDaOpcao(campo, texto) : texto;
  }

  if (typeof valor === 'number') {
    return Number.isFinite(valor) ? valor : undefined;
  }

  if (typeof valor === 'boolean') {
    return valor;
  }

  if (Array.isArray(valor) && valor.length > 0 && valor.every((i) => typeof i === 'string')) {
    return valor.map((item) => (campo.opcoes ? chaveDaOpcao(campo, item) : item.trim()));
  }

  return undefined;
}

/**
 * Os extras do JSON do modelo: `dados` (só chaves da lista de campos propostos, a mesma que
 * foi no pedido), `leadQuente`, `resumoDoLead` e `tags` (só chaves das tags que foram no pedido,
 * S1-B09). JSON ilegível ou sem extras: nada.
 *
 * @param {unknown} texto  a resposta crua do modelo
 * @param {CampoDaExtracao[]} campos
 * @param {TagDoBot[]} [tags]
 * @returns {ExtrasDoModelo}
 */
export function interpretarExtras(texto, campos, tags = []) {
  if (typeof texto !== 'string') {
    return { ...SEM_EXTRAS, tags: [] };
  }

  let json;

  try {
    json = JSON.parse(semCerca(texto));
  } catch {
    return { ...SEM_EXTRAS, tags: [] };
  }

  if (!ehObjeto(json)) {
    return { ...SEM_EXTRAS, tags: [] };
  }

  const porChave = new Map(campos.map((campo) => [campo.chave, campo]));
  /** @type {Record<string, unknown>} */
  const dados = {};

  for (const [chave, valor] of Object.entries(ehObjeto(json.dados) ? json.dados : {})) {
    const campo = porChave.get(chave);
    const proposto = campo ? valorProposto(campo, valor) : undefined;

    if (proposto !== undefined && Object.keys(dados).length < LIMITES_DE_VENDAS.CAMPOS_POR_RODADA) {
      dados[chave] = proposto;
    }
  }

  const leadQuente = json.leadQuente === true;
  const resumo = typeof json.resumoDoLead === 'string' ? json.resumoDoLead.trim() : '';

  return {
    dados,
    leadQuente,
    resumoDoLead: leadQuente && resumo ? resumo.slice(0, LIMITES_DE_VENDAS.RESUMO_MAX) : null,
    tags: tagsPropostas(json.tags, tags),
  };
}

/** @param {unknown} valor */
const vazio = (valor) =>
  valor === null ||
  valor === undefined ||
  (typeof valor === 'string' && !valor.trim()) ||
  (Array.isArray(valor) && valor.length === 0);

/**
 * Forma de comparar com o cadastro: só dígitos em telefone e documentos, minúsculas em texto.
 *
 * @param {CampoDaExtracao} campo
 * @param {unknown} valor
 */
function comparavel(campo, valor) {
  if (typeof valor === 'string') {
    return TIPOS_SO_DIGITOS.has(campo.tipo ?? '')
      ? valor.replace(/\D/gu, '')
      : valor.trim().toLowerCase();
  }

  return JSON.stringify(valor);
}

/**
 * O bot só preenche campo vazio. Igual ao cadastro: descartado. Diferente do cadastro: fica
 * para o atendente (`valor_diferente_do_cadastro`), nunca sobrescreve.
 *
 * @param {Record<string, unknown>} dados
 * @param {CampoDaExtracao[]} campos
 * @param {{ campos?: Record<string, unknown> } | null} pessoa  o que o BOT lê da pessoa
 * @returns {{ aGravar: Record<string, unknown>, pendencias: PendenciaLocal[] }}
 */
export function separarProposta(dados, campos, pessoa) {
  const porChave = new Map(campos.map((campo) => [campo.chave, campo]));
  const atuais = pessoa?.campos ?? {};
  /** @type {Record<string, unknown>} */
  const aGravar = {};
  /** @type {PendenciaLocal[]} */
  const pendencias = [];

  for (const [chave, valor] of Object.entries(dados)) {
    const campo = porChave.get(chave);

    if (!campo) {
      continue;
    }

    const atual = atuais[chave];

    if (vazio(atual)) {
      aGravar[chave] = valor;
    } else if (comparavel(campo, atual) !== comparavel(campo, valor)) {
      pendencias.push({
        chave,
        rotulo: campo.rotulo,
        valor,
        motivo: MOTIVOS_DA_PROPOSTA.VALOR_DIFERENTE_DO_CADASTRO,
      });
    }
  }

  return { aGravar, pendencias };
}
