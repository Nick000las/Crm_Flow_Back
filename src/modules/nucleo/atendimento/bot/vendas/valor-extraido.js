/**
 * @file Extração a cada turno (S2-AJ03 a): saneia e confere, pelo tipo e pela lista de opções do
 * campo, o valor que o modelo extraiu da fala do cliente, antes de ele ir ao CRM. Valor fora da
 * lista ou do tipo é descartado aqui (não vira gravação nem aviso ao atendente). Funções puras.
 */
import { DIGITOS_POR_TIPO, LIMITES_DE_VENDAS } from './constants.js';

/**
 * @typedef {import('./extracao.js').CampoDaExtracao} CampoDaExtracao
 */

/** Tipos sem valor que saia de uma conversa: o bot nunca propõe (usuário, endereço, intervalo). */
const TIPOS_SEM_PROPOSTA = Object.freeze(['usuario', 'endereco', 'intervalo_datas']);
const TIPOS_NUMERICOS = Object.freeze(['numero', 'monetario']);
const TIPOS_DE_LISTA = Object.freeze(['selecao', 'selecao_multipla']);
const TIPOS_DE_TEXTO = Object.freeze(['texto', 'texto_longo']);

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;
const NUMERO_ESCRITO = /^-?\d+(?:[.,]\d+)?$/u;
// Controle (quebra de linha inclusa), marcas de bloco do prompt e espaço repetido.
const CONTROLE = /[\p{Cc}\p{Cf}]+/gu;
const MARCAS = /[<>]/gu;
const ESPACOS = /\s+/gu;
const ACENTOS = /\p{M}+/gu;
// "Kit Pro", "kit_pro" e "kit-pro" casam com a mesma opção.
const SEPARADORES = /[\s_-]+/gu;

/**
 * Texto saneado: sem caracteres de controle, sem `<` e `>` (as marcas dos blocos do prompt),
 * espaços juntados e aparado. Vazio ou acima do limite: `null` (valor comprido demais não é um
 * dado de cadastro; nunca é cortado pela metade).
 *
 * @param {string} texto
 * @returns {string | null}
 */
export function sanearTexto(texto) {
  const limpo = texto.replace(CONTROLE, ' ').replace(MARCAS, ' ').replace(ESPACOS, ' ').trim();

  return limpo && limpo.length <= LIMITES_DE_VENDAS.CARACTERES_POR_VALOR ? limpo : null;
}

/** @param {string} texto */
const comparavel = (texto) =>
  texto.normalize('NFD').replace(ACENTOS, '').replace(SEPARADORES, ' ').trim().toLowerCase();

/**
 * A chave da opção pelo que o modelo escreveu (a chave ou o rótulo, sem diferenciar maiúscula,
 * acento nem separador: espaço, `_` e `-`). Sem opção que case: `undefined` (o valor fora da lista é descartado).
 *
 * @param {CampoDaExtracao} campo
 * @param {unknown} valor
 * @returns {string | undefined}
 */
export function opcaoDaLista(campo, valor) {
  if (typeof valor !== 'string' || !campo.opcoes?.length) {
    return undefined;
  }

  const procurado = comparavel(valor);
  const opcao = campo.opcoes.find(
    (item) => comparavel(item.chave) === procurado || comparavel(item.rotulo) === procurado,
  );

  return opcao?.chave;
}

/**
 * Seleção (S2-AJ03): só a chave de uma opção da lista. Múltipla: as que casam, sem repetir;
 * nenhuma casou, descartado.
 *
 * @param {CampoDaExtracao} campo
 * @param {unknown} valor
 */
function valorDeLista(campo, valor) {
  if (campo.tipo === 'selecao_multipla' || (Array.isArray(valor) && campo.tipo !== 'selecao')) {
    const itens = Array.isArray(valor) ? valor : [valor];
    const chaves = [...new Set(itens.map((item) => opcaoDaLista(campo, item)).filter(Boolean))];

    return chaves.length > 0 ? chaves : undefined;
  }

  return opcaoDaLista(campo, valor);
}

/** @param {unknown} valor */
function valorNumerico(valor) {
  if (typeof valor === 'number') {
    return Number.isFinite(valor) ? valor : undefined;
  }

  if (typeof valor === 'string' && NUMERO_ESCRITO.test(valor.trim())) {
    return Number(valor.trim().replace(',', '.'));
  }

  return undefined;
}

/**
 * Texto do tipo conferido: e-mail no formato, documentos e telefone com a quantidade de dígitos,
 * data que o `Date` entende. Os demais textos só saneados.
 *
 * @param {string | null} tipo
 * @param {string} texto  já saneado
 */
function textoDoTipo(tipo, texto) {
  const digitos = DIGITOS_POR_TIPO[/** @type {keyof typeof DIGITOS_POR_TIPO} */ (tipo ?? '')];

  if (digitos) {
    const quantos = texto.replace(/\D/gu, '').length;

    return quantos >= digitos.min && quantos <= digitos.max ? texto : undefined;
  }

  if (tipo === 'email') {
    return EMAIL.test(texto) ? texto.toLowerCase() : undefined;
  }

  if (tipo === 'data') {
    return Number.isNaN(Date.parse(texto)) ? undefined : texto;
  }

  return texto;
}

/**
 * O valor que vale propor ao CRM para o campo, já saneado e no formato do tipo; `undefined` se
 * deve ser descartado (vazio, fora da lista, fora do tipo, objeto, tipo sem proposta). O CRM
 * confere tudo de novo na gravação (`gravarCamposPeloBot`); isto só evita mandar o que nunca
 * passaria e evita que o atendente receba aviso de valor inventado.
 *
 * @param {CampoDaExtracao} campo
 * @param {unknown} valor
 * @returns {unknown}
 */
export function valorDoCampo(campo, valor) {
  const tipo = campo.tipo ?? null;

  if (tipo && TIPOS_SEM_PROPOSTA.includes(tipo)) {
    return undefined;
  }

  if (campo.opcoes?.length || (tipo && TIPOS_DE_LISTA.includes(tipo))) {
    return valorDeLista(campo, valor);
  }

  if (tipo && TIPOS_NUMERICOS.includes(tipo)) {
    return valorNumerico(valor);
  }

  if (tipo === 'booleano') {
    return typeof valor === 'boolean' ? valor : undefined;
  }

  if (typeof valor === 'number') {
    // Sem tipo, vai como veio; em campo de texto, vira texto ("3" unidades).
    if (!Number.isFinite(valor) || (tipo && !TIPOS_DE_TEXTO.includes(tipo))) {
      return undefined;
    }

    return tipo ? String(valor) : valor;
  }

  if (typeof valor !== 'string') {
    return undefined;
  }

  const texto = sanearTexto(valor);

  return texto === null ? undefined : textoDoTipo(tipo, texto);
}
