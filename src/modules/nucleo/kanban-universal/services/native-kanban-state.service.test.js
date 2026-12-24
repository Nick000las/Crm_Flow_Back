/* eslint-disable no-magic-numbers -- contagens, datas e status literais nos casos */
import { describe, expect, it } from 'vitest';

import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { comVinculo, fail, present } from './native-kanban-state.service.js';

describe('estado do Kanban nativo', () => {
  it.each([
    [false, HTTP_STATUS.NOT_FOUND, ERROR_CODES.RESOURCE_NOT_FOUND],
    [true, HTTP_STATUS.CONFLICT, ERROR_CODES.RESOURCE_CONFLICT],
  ])('fail(conflito=%s) lança %s', (conflict, statusCode, code) => {
    expect(() => fail('m', conflict)).toThrow(expect.objectContaining({ statusCode, code }));
  });

  it('apresenta em camelCase, sem colunas internas', () => {
    expect(
      present({
        order: 2,
        board_id: 'b',
        tenant_id: 't',
        entidade_tipo: 'lead',
        entidade_id: 'e',
      }),
    ).toEqual({ ordem: 2, boardId: 'b' });
  });

  it.each([null, undefined])('mantém %s', (row) => {
    expect(present(row)).toBe(row);
  });

  it('expõe o vínculo só por comVinculo', () => {
    expect(comVinculo({ id: 'c', entidade_tipo: 'lead', entidade_id: 'e' })).toEqual({
      id: 'c',
      vinculo: { tipo: 'lead', id: 'e' },
    });

    expect(comVinculo({ id: 'c', entidade_id: null })).toEqual({ id: 'c', vinculo: null });
  });
});
