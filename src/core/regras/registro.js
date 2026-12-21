/**
 * @file Registro dos tipos de regra (M8.1): cada módulo declara os seus em `Module.tiposDeRegra`
 * e o core só os consulta, sem conhecer nenhum. O registro dos módulos é congelado na partida.
 */
import { modulosRegistrados } from '#core/registry/modules.js';

/**
 * @typedef {import('#core/types/module.js').TipoDeRegra} TipoDeRegra
 */

/** @returns {(TipoDeRegra & { modulo: string })[]} cada tipo com a `key` do módulo dono */
export function tiposDeRegra() {
  return modulosRegistrados().flatMap((modulo) =>
    (modulo.tiposDeRegra ?? []).map((tipo) => ({ ...tipo, modulo: modulo.key })),
  );
}

/**
 * @param {string} tipo
 * @returns {(TipoDeRegra & { modulo: string }) | undefined}
 */
export function tipoDeRegra(tipo) {
  return tiposDeRegra().find((candidato) => candidato.tipo === tipo);
}

/**
 * Regra que olha todos os módulos juntos, conferida ao subir: um tipo repetido deixaria o
 * segundo inalcançável. (O prefixo da `key` já impede a colisão; isto é a segunda trava.)
 *
 * @param {import('#core/types/module.js').Module[]} modulos
 */
export function assertTiposDeRegraValidos(modulos) {
  const nomes = modulos.flatMap((modulo) => (modulo.tiposDeRegra ?? []).map((tipo) => tipo.tipo));
  const repetido = nomes.find((nome, indice) => nomes.indexOf(nome) !== indice);

  if (repetido) {
    throw new Error(`Tipo de regra duplicado: "${repetido}".`);
  }
}
