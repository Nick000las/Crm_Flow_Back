/**
 * @file Número de teste no WhatsApp (S2-A17): normalização e comparação do número do dono.
 * Funções puras, sem banco. O número é DADO: nunca vai ao log.
 */

const DDI_BR = '55';
const TAMANHO_FIXO = 12;
const TAMANHO_CELULAR = 13;
const TAMANHO_DO_DDD = 2;
const FIM_DO_DDI = DDI_BR.length;
const FIM_DO_DDD = FIM_DO_DDI + TAMANHO_DO_DDD;
const PRIMEIRO_DIGITO_DE_CELULAR = /^[6-9]/;

/**
 * Só dígitos, com o DDI 55 (o front manda assim; sem DDI, entra o 55). `null` se não for um número
 * brasileiro de 12 (fixo) ou 13 (celular) dígitos.
 *
 * @param {unknown} texto
 * @returns {string | null}
 */
export function normalizarNumeroDeTeste(texto) {
  const digitos = String(texto ?? '').replace(/\D/gu, '');

  if (digitos.length === 0) {
    return null;
  }

  const comDdi =
    digitos.startsWith(DDI_BR) && digitos.length >= TAMANHO_FIXO ? digitos : `${DDI_BR}${digitos}`;

  return comDdi.length === TAMANHO_FIXO || comDdi.length === TAMANHO_CELULAR ? comDdi : null;
}

/**
 * As formas com que a Meta pode entregar o mesmo número: com e sem o 9º dígito do celular
 * (`55 11 9 1234-5678` e `55 11 1234-5678`).
 *
 * @param {string} numero  só dígitos com DDI
 * @returns {string[]}
 */
export function variantesDoNumero(numero) {
  const variantes = new Set([numero]);
  const ddd = numero.slice(FIM_DO_DDI, FIM_DO_DDD);
  const resto = numero.slice(FIM_DO_DDD);

  if (numero.length === TAMANHO_CELULAR && resto.startsWith('9')) {
    variantes.add(`${DDI_BR}${ddd}${resto.slice(1)}`);
  } else if (numero.length === TAMANHO_FIXO && PRIMEIRO_DIGITO_DE_CELULAR.test(resto)) {
    variantes.add(`${DDI_BR}${ddd}9${resto}`);
  }

  return [...variantes];
}

/**
 * O `waId` que chegou é o número de teste cadastrado?
 *
 * @param {unknown} waId
 * @param {string | null | undefined} cadastrado
 */
export function mesmoNumero(waId, cadastrado) {
  if (typeof waId !== 'string' || !cadastrado) {
    return false;
  }

  return variantesDoNumero(cadastrado).includes(waId.replace(/\D/gu, ''));
}
