/* eslint-disable no-magic-numbers -- posições e minutos de fixture */
import { describe, expect, it } from 'vitest';

import { criarRegraLembreteBodySchema } from './lembretes.schema.js';

const base = {
  tipoAtividade: 'reuniao',
  canal: 'whatsapp',
  antecedenciaMinutos: 60,
  templateId: '77777777-7777-4777-8777-777777777777',
};

describe('M6.3: corpo da regra de WhatsApp', () => {
  it('normaliza a posição ("07" vira 7) e recusa a mesma posição escrita duas vezes', () => {
    const ok = criarRegraLembreteBodySchema.parse({ ...base, variaveis: { '07': 'nome' } });

    expect(ok.variaveis).toEqual({ 7: 'nome' });

    expect(
      criarRegraLembreteBodySchema.safeParse({ ...base, variaveis: { 1: 'nome', '01': 'data' } })
        .success,
    ).toBe(false);
  });

  it('só aceita nome, data, hora e empresa_tenant', () => {
    expect(
      criarRegraLembreteBodySchema.safeParse({ ...base, variaveis: { 1: 'cpf' } }).success,
    ).toBe(false);
  });
});
