/**
 * @file Cursor opaco da paginação do inbox (S1-E01): a posição `(instante, id)` da última linha
 * da página, em base64url, e nas mensagens também o `seq` (R-28, migration 0105), o desempate por
 * ordem de gravação. Funções puras; o instante vai como o texto do Postgres, com microssegundos,
 * para o cursor não pular nem repetir linhas do mesmo milissegundo. Cursor antigo, sem `seq`,
 * continua aceito: o repository acha o `seq` pelo `id`.
 */
import { Buffer } from 'node:buffer';

import { z } from 'zod';

import { erroDeValidacao } from '#core/errors/app-error.js';

/**
 * `to_char(..., 'YYYY-MM-DD"T"HH24:MI:SS.US')`: o instante gravado, sem fuso (as colunas são
 * `TIMESTAMP`), com os seis dígitos dos microssegundos.
 */
const INSTANTE_DO_BANCO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}$/;

/** `mensagens.seq` (identity, começa em 1), até 19 dígitos. */
const SEQ_DO_BANCO = /^[1-9]\d{0,18}$/;

const conteudoSchema = z
  .object({
    o: z.string(),
    em: z.string().regex(INSTANTE_DO_BANCO),
    id: z.string().uuid(),
    // BIGINT como texto (o JSON não guarda 64 bits sem perda).
    seq: z.string().regex(SEQ_DO_BANCO).optional(),
  })
  .strict();

const cursorInvalido = () => erroDeValidacao('cursor', 'Cursor inválido');

/**
 * @typedef {{ em: string, id: string, seq?: string }} PosicaoDoCursor
 *   `em`: o instante no formato do banco; `id`: a linha; `seq`: o desempate das mensagens
 *   (ausente na lista de conversas e no cursor anterior à 0105).
 */

/**
 * O cursor da próxima página, a partir da última linha desta.
 *
 * @param {string} ordem  a lista a que o cursor pertence (`PAGINACAO_DO_INBOX.ORDEM_*`)
 * @param {PosicaoDoCursor} posicao
 * @returns {string}
 */
export function escreverCursor(ordem, { em, id, seq }) {
  const conteudo = seq ? { o: ordem, em, id, seq: String(seq) } : { o: ordem, em, id };

  return Buffer.from(JSON.stringify(conteudo)).toString('base64url');
}

/**
 * A posição guardada no cursor, ou `null` sem cursor (primeira página). Cursor ilegível, de
 * outra lista ou com valores fora do formato: 400.
 *
 * @param {string | undefined} cursor
 * @param {string} ordem
 * @returns {PosicaoDoCursor | null}
 */
export function lerCursor(cursor, ordem) {
  if (!cursor) {
    return null;
  }

  let conteudo;

  try {
    conteudo = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    throw cursorInvalido();
  }

  const lido = conteudoSchema.safeParse(conteudo);

  if (!lido.success || lido.data.o !== ordem) {
    throw cursorInvalido();
  }

  const { em, id, seq } = lido.data;

  return seq ? { em, id, seq } : { em, id };
}
