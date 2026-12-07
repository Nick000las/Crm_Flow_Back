/**
 * @file Mascara dados sensíveis num texto antes de ir ao modelo ou ao registro (S1-C11,
 * SEG-02): cartão (com Luhn), senha e código de segurança rotulados, CPF e CNPJ com dígito
 * verificador e RG rotulado. Funções puras, sem log.
 */
import { DOCUMENTOS, MARCADORES_SENSIVEIS } from './constants.js';

/**
 * Regras:
 *
 * - CPF e CNPJ só são mascarados com o dígito verificador certo (número qualquer de 11 ou 14
 *   dígitos não vira documento). Sequência de um dígito só (111.111.111-11) não vale.
 * - Cartão: 13 a 19 dígitos, com ou sem espaço ou hífen entre eles, que passam no Luhn.
 * - Senha, PIN, CVV, código de segurança: só com o rótulo; o valor seguinte some. Com
 *   separador (":", "=", "é") qualquer palavra some; sem separador, só valor com dígito ou
 *   símbolo ("senha do app" fica).
 * - RG: só rotulado ("RG", "R.G.", "identidade", "registro geral"), porque não tem formato
 *   nacional.
 * - `permitidos`: dígitos que não são mascarados (os documentos da própria empresa, que estão
 *   na base do negócio e o bot pode informar).
 */

const SO_DIGITOS = /\D/gu;
const CPF = /(?<![\d./-])\d{3}\.?\d{3}\.?\d{3}-?\d{2}(?![\d/-]|\.\d)/gu;
const CNPJ = /(?<![\d./-])\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}(?![\d/-]|\.\d)/gu;
const CARTAO = /(?<![\d-])\d(?:[ -]?\d){12,18}(?![\d-])/gu;
const SENHA =
  /(?<![\p{L}\p{N}])(senhas?|password|passwd|pin|cvv|cvc|c[oó]digo de seguran[cç]a)(?![\p{L}\p{N}])(\s*(?:[:=]|[ée]h?(?![\p{L}\p{N}]))\s*|\s+)(\S+)/giu;
const RG =
  /(?<![\p{L}\p{N}])(r\.?\s?g\.?|identidade|registro geral)(?![\p{L}\p{N}])(\s*(?:n[º°o]\.?\s*)?[:-]?\s*)(\d[\d.-]{3,12}[\dxX])(?![\p{L}\p{N}])/giu;
const VALOR_COM_DIGITO_OU_SIMBOLO = /[\d\W_]/u;
const SEPARADOR_EXPLICITO = /[:=]|[ée]/iu;

/** @param {string} digitos */
const digitoUnico = (digitos) => /^(\d)\1*$/u.test(digitos);

/**
 * Dígito verificador no módulo 11 (CPF e CNPJ).
 *
 * @param {number[]} numeros
 * @param {readonly number[]} pesos
 */
function digitoModulo11(numeros, pesos) {
  const soma = pesos.reduce((total, peso, indice) => total + peso * numeros[indice], 0);
  const resto = soma % DOCUMENTOS.MODULO_11;

  return resto < DOCUMENTOS.RESTO_MINIMO ? 0 : DOCUMENTOS.MODULO_11 - resto;
}

/** @param {string} digitos  só dígitos */
export function cpfValido(digitos) {
  if (digitos.length !== DOCUMENTOS.CPF_DIGITOS || digitoUnico(digitos)) {
    return false;
  }

  const numeros = [...digitos].map(Number);
  const base = DOCUMENTOS.CPF_BASE;
  const topo = base + 1;
  const pesos1 = Array.from({ length: base }, (_, i) => topo - i);
  const pesos2 = Array.from({ length: topo }, (_, i) => topo + 1 - i);

  return (
    digitoModulo11(numeros, pesos1) === numeros[base] &&
    digitoModulo11(numeros, pesos2) === numeros[base + 1]
  );
}

/** @param {string} digitos  só dígitos */
export function cnpjValido(digitos) {
  if (digitos.length !== DOCUMENTOS.CNPJ_DIGITOS || digitoUnico(digitos)) {
    return false;
  }

  const numeros = [...digitos].map(Number);
  const primeiro = DOCUMENTOS.PESOS_CNPJ_1.length;
  const segundo = DOCUMENTOS.PESOS_CNPJ_2.length;

  return (
    digitoModulo11(numeros, DOCUMENTOS.PESOS_CNPJ_1) === numeros[primeiro] &&
    digitoModulo11(numeros, DOCUMENTOS.PESOS_CNPJ_2) === numeros[segundo]
  );
}

/** @param {string} digitos  só dígitos */
export function luhnValido(digitos) {
  if (
    digitos.length < DOCUMENTOS.CARTAO_MIN_DIGITOS ||
    digitos.length > DOCUMENTOS.CARTAO_MAX_DIGITOS ||
    digitoUnico(digitos)
  ) {
    return false;
  }

  let soma = 0;

  [...digitos].reverse().forEach((caractere, indice) => {
    let numero = Number(caractere);

    if (indice % DOCUMENTOS.LUHN_DOBRO === 1) {
      numero *= DOCUMENTOS.LUHN_DOBRO;
      numero = numero > DOCUMENTOS.LUHN_MAIOR ? numero - DOCUMENTOS.LUHN_MAIOR : numero;
    }

    soma += numero;
  });

  return soma % DOCUMENTOS.MODULO_10 === 0;
}

/**
 * Troca cada trecho que casa e é válido pelo marcador.
 *
 * @param {string} texto
 * @param {RegExp} padrao
 * @param {(digitos: string) => boolean} valido
 * @param {string} marcador
 * @param {Set<string>} permitidos
 */
function trocarNumeros(texto, padrao, valido, marcador, permitidos) {
  return texto.replace(padrao, (trecho) => {
    const digitos = trecho.replace(SO_DIGITOS, '');

    return valido(digitos) && !permitidos.has(digitos) ? marcador : trecho;
  });
}

/** @param {string} texto */
function trocarSenhas(texto) {
  return texto.replace(SENHA, (trecho, rotulo, separador, valor) => {
    const explicito = SEPARADOR_EXPLICITO.test(separador);

    if (!explicito && !VALOR_COM_DIGITO_OU_SIMBOLO.test(valor)) {
      return trecho;
    }

    return `${rotulo}${separador}${MARCADORES_SENSIVEIS.SENHA}`;
  });
}

/**
 * @param {string} texto
 * @param {Set<string>} permitidos
 */
function trocarRg(texto, permitidos) {
  return texto.replace(RG, (trecho, rotulo, separador, valor) =>
    permitidos.has(valor.replace(/[^\dxX]/gu, ''))
      ? trecho
      : `${rotulo}${separador}${MARCADORES_SENSIVEIS.RG}`,
  );
}

/**
 * Os documentos (CPF, CNPJ, cartão) que aparecem num texto, só dígitos. Serve para liberar os
 * da própria empresa (base do negócio).
 *
 * @param {string} texto
 * @returns {Set<string>}
 */
export function documentosDoTexto(texto) {
  const achados = new Set();

  if (typeof texto !== 'string') {
    return achados;
  }

  for (const [padrao, valido] of [
    [CNPJ, cnpjValido],
    [CPF, cpfValido],
    [CARTAO, luhnValido],
  ]) {
    for (const trecho of texto.match(padrao) ?? []) {
      const digitos = trecho.replace(SO_DIGITOS, '');

      if (/** @type {(d: string) => boolean} */ (valido)(digitos)) {
        achados.add(digitos);
      }
    }
  }

  for (const casamento of texto.matchAll(RG)) {
    achados.add(casamento[3].replace(/[^\dxX]/gu, ''));
  }

  return achados;
}

/**
 * Mascara os dados sensíveis do texto. A ordem importa: CNPJ e CPF antes do cartão (um CNPJ
 * pode passar no Luhn) e os rotulados por último.
 *
 * @param {string | null | undefined} texto
 * @param {{ permitidos?: Set<string>, senhas?: boolean }} [opcoes]
 *   `senhas: false` não mascara rótulo de senha (texto do próprio bot, que pode dizer
 *   "senha: acesse o site")
 * @returns {string | null | undefined}
 */
export function mascararDadosSensiveis(texto, { permitidos = new Set(), senhas = true } = {}) {
  if (typeof texto !== 'string' || !texto) {
    return texto;
  }

  let mascarado = trocarNumeros(texto, CNPJ, cnpjValido, MARCADORES_SENSIVEIS.CNPJ, permitidos);

  mascarado = trocarNumeros(mascarado, CPF, cpfValido, MARCADORES_SENSIVEIS.CPF, permitidos);
  mascarado = trocarNumeros(mascarado, CARTAO, luhnValido, MARCADORES_SENSIVEIS.CARTAO, permitidos);
  mascarado = trocarRg(mascarado, permitidos);

  return senhas ? trocarSenhas(mascarado) : mascarado;
}
