/**
 * @file Schema Zod da configuração do transbordo (S1-D04): as três listas que o dono acrescenta
 * ao padrão (pedido de humano, palavras de risco, assuntos que vão para humano).
 */
import { z } from 'zod';

import { LIMITES_DO_TRANSBORDO } from '../constants.js';
import { normalizarTermo } from '../gatilhos.js';

const { ITENS_POR_LISTA, TERMO_MINIMO, TERMO_MAXIMO } = LIMITES_DO_TRANSBORDO;

const termo = z
  .string({ invalid_type_error: 'Cada termo deve ser um texto.' })
  .trim()
  .min(TERMO_MINIMO, `Cada termo precisa de ${TERMO_MINIMO} caracteres ou mais.`)
  .max(TERMO_MAXIMO, `Cada termo aceita até ${TERMO_MAXIMO} caracteres.`)
  .refine((valor) => normalizarTermo(valor).length >= TERMO_MINIMO, {
    message: 'O termo precisa ter letras ou números.',
  });

/** Lista sem repetidos (pela forma sem acento e minúscula). */
const lista = z
  .array(termo, { invalid_type_error: 'Envie uma lista de termos.' })
  .max(ITENS_POR_LISTA, `Cada lista aceita até ${ITENS_POR_LISTA} termos.`)
  .default([])
  .transform((itens) => {
    const vistos = new Set();

    return itens.filter((item) => {
      const chave = normalizarTermo(item);

      if (vistos.has(chave)) {
        return false;
      }

      vistos.add(chave);

      return true;
    });
  });

export const configDoTransbordoBodySchema = z
  .object({
    pedidoHumano: lista,
    palavrasDeRisco: lista,
    assuntosParaHumano: lista,
  })
  .strict();
