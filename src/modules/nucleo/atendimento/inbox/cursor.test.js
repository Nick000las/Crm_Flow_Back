/**
 * @file Testes do cursor do inbox (S1-E01): ida e volta, lista errada e conteúdo fora do formato.
 */
import { Buffer } from 'node:buffer';

import { describe, expect, it } from 'vitest';

import { HTTP_STATUS } from '#shared/constants/index.js';

import { PAGINACAO_DO_INBOX } from './constants.js';
import { escreverCursor, lerCursor } from './cursor.js';

const ID = '00000000-0000-4000-8000-0000000000c1';
const EM = '2026-12-06T10:15:30.123456';
const { ORDEM_DAS_CONVERSAS, ORDEM_DAS_MENSAGENS } = PAGINACAO_DO_INBOX;

const codificar = (objeto) => Buffer.from(JSON.stringify(objeto)).toString('base64url');

describe('cursor do inbox', () => {
  it('volta a posição que escreveu, com os microssegundos', () => {
    const cursor = escreverCursor(ORDEM_DAS_CONVERSAS, { em: EM, id: ID });

    expect(lerCursor(cursor, ORDEM_DAS_CONVERSAS)).toEqual({ em: EM, id: ID });
  });

  it('mensagens (R-28): leva o `seq`; o cursor antigo, sem `seq`, continua valendo', () => {
    const cursor = escreverCursor(ORDEM_DAS_MENSAGENS, { em: EM, id: ID, seq: '9007199254740993' });
    const antigo = codificar({ o: ORDEM_DAS_MENSAGENS, em: EM, id: ID });

    expect(lerCursor(cursor, ORDEM_DAS_MENSAGENS)).toEqual({
      em: EM,
      id: ID,
      seq: '9007199254740993',
    });

    expect(lerCursor(antigo, ORDEM_DAS_MENSAGENS)).toEqual({ em: EM, id: ID });
  });

  it('sem cursor: primeira página', () => {
    expect(lerCursor(undefined, ORDEM_DAS_CONVERSAS)).toBeNull();
  });

  it('cursor de outra lista: 400', () => {
    const cursor = escreverCursor(ORDEM_DAS_CONVERSAS, { em: EM, id: ID });

    expect(() => lerCursor(cursor, ORDEM_DAS_MENSAGENS)).toThrow(
      expect.objectContaining({ statusCode: HTTP_STATUS.BAD_REQUEST }),
    );
  });

  it.each([
    ['texto que não é JSON', Buffer.from('nao-json').toString('base64url')],
    ['id que não é uuid', codificar({ o: ORDEM_DAS_CONVERSAS, em: EM, id: 'x' })],
    [
      'instante sem microssegundos',
      codificar({ o: ORDEM_DAS_CONVERSAS, em: '2026-12-06', id: ID }),
    ],
    ['instante com SQL', codificar({ o: ORDEM_DAS_CONVERSAS, em: `${EM}'; --`, id: ID })],
    ['campo a mais', codificar({ o: ORDEM_DAS_CONVERSAS, em: EM, id: ID, x: 1 })],
  ])('%s: 400', (_caso, cursor) => {
    expect(() => lerCursor(cursor, ORDEM_DAS_CONVERSAS)).toThrow(
      expect.objectContaining({ statusCode: HTTP_STATUS.BAD_REQUEST }),
    );
  });

  it.each([
    ['seq que não é número', '1; --'],
    ['seq numérico (não texto)', 1],
    ['seq zero', '0'],
  ])('mensagens, %s: 400', (_caso, seq) => {
    const cursor = codificar({ o: ORDEM_DAS_MENSAGENS, em: EM, id: ID, seq });

    expect(() => lerCursor(cursor, ORDEM_DAS_MENSAGENS)).toThrow(
      expect.objectContaining({ statusCode: HTTP_STATUS.BAD_REQUEST }),
    );
  });
});
