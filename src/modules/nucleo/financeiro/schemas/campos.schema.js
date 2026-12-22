/**
 * @file Campos que os contratos do financeiro repetem: ids, centavos inteiros e textos.
 */
import { z } from 'zod';

import { LIMITES } from '../constants.js';

const CENTAVOS_INTEIROS = 'Informe o valor em centavos inteiros';

/** @param {string} campo */
export const idSchema = (campo) =>
  z.string({ required_error: `Informe ${campo}` }).uuid(`${campo} inválido`);

export const centavos = (minimo) =>
  z
    .number({ required_error: CENTAVOS_INTEIROS, invalid_type_error: CENTAVOS_INTEIROS })
    .int(CENTAVOS_INTEIROS)
    .min(minimo, minimo > 0 ? 'O valor tem de ser maior que zero' : 'O valor não pode ser negativo')
    .max(LIMITES.MAX_CENTAVOS, 'Valor acima do máximo');

export const positivo = centavos(1);
export const naoNegativo = centavos(0);

/** @param {number} maximo @param {string} rotulo */
export const texto = (maximo, rotulo) =>
  z
    .string({ required_error: `Informe ${rotulo}`, invalid_type_error: `Informe ${rotulo}` })
    .trim()
    .min(1, `Informe ${rotulo}`)
    .max(maximo, `${rotulo} com no máximo ${maximo} caracteres`);

/** Texto opcional: vazio ou `null` apaga. */
export const textoOpcional = (maximo, rotulo) =>
  z
    .string()
    .trim()
    .max(maximo, `${rotulo} com no máximo ${maximo} caracteres`)
    .transform((valor) => valor || null)
    .nullable()
    .optional();

export const booleanoDaQuery = z
  .enum(['true', 'false'])
  .transform((valor) => valor === 'true')
  .optional();

/** @param {Record<string, unknown>} corpo */
export const temAlgumCampo = (corpo) => Object.values(corpo).some((valor) => valor !== undefined);
