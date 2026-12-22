/**
 * @file Testes do endereço, do link do mapa e das instruções de preparo na borda (S3-A03).
 */
import { describe, expect, it } from 'vitest';

import { LIMITES_AGENDA } from '../constants.js';
import { criarRecursoBodySchema, editarRecursoBodySchema } from './recursos.schema.js';
import { editarServicoBodySchema } from './servicos.schema.js';

const link = (linkDoMapa) => editarRecursoBodySchema.safeParse({ linkDoMapa });

describe('link do mapa', () => {
  it('aceita https e vazio vira nulo', () => {
    expect(link('https://maps.app.goo.gl/abc').data.linkDoMapa).toBe('https://maps.app.goo.gl/abc');
    expect(link('  ').data.linkDoMapa).toBeNull();
    expect(link(null).data.linkDoMapa).toBeNull();
  });

  it.each([
    'javascript:alert(1)',
    'data:text/html,oi',
    'http://maps.google.com',
    'https://usuario:senha@maps.google.com',
    'https://maps.google.com/a b',
    'maps.google.com',
    'https://localhost',
    `https://maps.google.com/${'a'.repeat(LIMITES_AGENDA.LINK_DO_MAPA_MAXIMO)}`,
  ])('recusa %s', (valor) => {
    expect(link(valor).success).toBe(false);
  });
});

describe('limites', () => {
  it('endereço e preparo têm tamanho máximo', () => {
    const endereco = 'a'.repeat(LIMITES_AGENDA.ENDERECO_MAXIMO + 1);
    const instrucoesDePreparo = 'a'.repeat(LIMITES_AGENDA.INSTRUCOES_DE_PREPARO_MAXIMAS + 1);

    expect(criarRecursoBodySchema.safeParse({ tipo: 'unidade', nome: 'U', endereco }).success).toBe(
      false,
    );

    expect(editarServicoBodySchema.safeParse({ instrucoesDePreparo }).success).toBe(false);
  });
});
