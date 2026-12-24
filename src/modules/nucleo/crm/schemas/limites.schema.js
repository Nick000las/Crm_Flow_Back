/**
 * @file Tetos das entradas de forma livre do CRM: o valor de campo ou de filtro, cujo tipo só o
 * service conhece, e o mapa `customFields`.
 */
import { z } from 'zod';

import { LIST_LIMITS, TEXT_LIMITS } from '#shared/constants/index.js';

/** Texto, lista (seleção múltipla) ou objeto raso (endereço, intervalo) dentro dos tetos. */
function dentroDosTetos(valor) {
  if (typeof valor === 'string') {
    return valor.length <= TEXT_LIMITS.TEXTO_EXTENSO;
  }

  if (Array.isArray(valor)) {
    return valor.length <= LIST_LIMITS.GRANDE && valor.every(dentroDosTetos);
  }

  if (typeof valor === 'object' && valor !== null && !(valor instanceof Date)) {
    const partes = Object.entries(valor);

    return (
      partes.length <= LIST_LIMITS.PEQUENA &&
      partes.every(([chave, parte]) => chave.length <= TEXT_LIMITS.CHAVE && dentroDosTetos(parte))
    );
  }

  return true;
}

/** Valor de tipo livre: aqui só o tamanho; o tipo é conferido no service. */
export const valorLivre = z.unknown().refine(dentroDosTetos, 'Valor grande demais');

/**
 * Mapa `{ chave: valor }` de campos, com teto de chaves e de tamanho por valor.
 *
 * @param {z.RawCreateParams} [mensagens]
 * @param {number} [maximoDeChaves]
 */
export const mapaDeValores = (mensagens, maximoDeChaves = LIST_LIMITS.GRANDE) =>
  z
    .record(
      z.string().max(TEXT_LIMITS.TEXTO_CURTO, 'Nome de campo longo demais'),
      valorLivre,
      mensagens,
    )
    .refine((mapa) => Object.keys(mapa).length <= maximoDeChaves, 'Campos demais de uma vez');
