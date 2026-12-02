import { describe, expect, it } from 'vitest';

import { paraEventoCRM } from './crm-evento.read-model.js';

const VALOR = 10;
const linha = (entidade, payload = {}) => ({
  id: 'e1',
  tenant_id: 't1',
  tipo: `${entidade}.updated`,
  entidade,
  entidade_id: 'x1',
  payload,
  txid: '42',
  seq: '7',
  criado_em: new Date('2026-11-24T12:00:00.000Z'),
});

describe('paraEventoCRM', () => {
  it('monta o EventoCRM do contrato, com a posição (txid, seq)', () => {
    expect(paraEventoCRM(linha('deal', { pipelineId: 'p1' }))).toEqual({
      id: 'e1',
      tenantId: 't1',
      tipo: 'deal.updated',
      entidade: { tipo: 'deal', id: 'x1' },
      chaves: { pipelineId: 'p1' },
      criadoEm: '2026-11-24T12:00:00.000Z',
      txid: '42',
      seq: '7',
    });
  });

  it('traduz a entidade: person → pessoa, formulário → form', () => {
    expect(paraEventoCRM(linha('person')).entidade.tipo).toBe('pessoa');
    expect(paraEventoCRM(linha('form_link')).entidade.tipo).toBe('form');
    expect(paraEventoCRM(linha('form_submission')).entidade.tipo).toBe('form');
    expect(paraEventoCRM(linha('outra')).entidade.tipo).toBe('outra');
  });

  it('chaves leva só os valores string do payload', () => {
    const evento = paraEventoCRM(
      linha('deal', { statusNovo: 'ganho', valor: VALOR, ativo: true, lista: ['a'], nada: null }),
    );

    expect(evento.chaves).toEqual({ statusNovo: 'ganho' });
    expect(paraEventoCRM(linha('deal', null)).chaves).toEqual({});
  });
});
