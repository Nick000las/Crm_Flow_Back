/**
 * @file Cursor opaco da linha do tempo da pessoa (E04): a posição `(instante, id)` do último evento
 * da página, em base64url, amarrada ao filtro de tipo (um cursor de um filtro não serve em outro).
 * Funções puras; o instante vem do banco com microssegundos, então a página seguinte não repete nem
 * pula eventos do mesmo milissegundo.
 */
import { Buffer } from 'node:buffer';

import { z } from 'zod';

import { erroDeValidacao } from '#core/errors/app-error.js';

/** `to_char(..., 'YYYY-MM-DD"T"HH24:MI:SS.US')` com `Z`: UTC com seis casas de fração. */
const INSTANTE_DO_BANCO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/u;

/** Maior tamanho do filtro gravado no cursor (o nome do tipo, ou `*`). */
const TAMANHO_MAXIMO_DO_FILTRO = 20;

const conteudoSchema = z
  .object({
    t: z.string().regex(INSTANTE_DO_BANCO),
    i: z.string().uuid(),
    f: z.string().max(TAMANHO_MAXIMO_DO_FILTRO),
  })
  .strict();

const cursorInvalido = () => erroDeValidacao('cursor', 'Cursor inválido');

/** Sem filtro de tipo, o cursor guarda `*`. */
export const FILTRO_TODOS = '*';

/**
 * @param {{ instante: string, id: string }} posicao  o último evento da página
 * @param {string | null} tipo  o filtro (`null`: todos)
 * @returns {string}
 */
export function escreverCursorDoHistorico({ instante, id }, tipo) {
  return Buffer.from(JSON.stringify({ t: instante, i: id, f: tipo ?? FILTRO_TODOS })).toString(
    'base64url',
  );
}

/**
 * A posição guardada no cursor, ou `null` (primeira página). Cursor ilegível ou de outro filtro: 400.
 *
 * @param {string | undefined} cursor
 * @param {string | null} tipo
 * @returns {{ instante: string, id: string } | null}
 */
export function lerCursorDoHistorico(cursor, tipo) {
  if (cursor === undefined) {
    return null;
  }

  let conteudo;

  try {
    conteudo = conteudoSchema.parse(JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')));
  } catch {
    throw cursorInvalido();
  }

  if (conteudo.f !== (tipo ?? FILTRO_TODOS)) {
    throw cursorInvalido();
  }

  return { instante: conteudo.t, id: conteudo.i };
}
