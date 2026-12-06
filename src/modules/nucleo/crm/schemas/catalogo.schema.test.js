import { describe, expect, it } from 'vitest';

import { LIMITES_CATALOGO } from '../constants.js';
import {
  criarItemBodySchema,
  editarItemBodySchema,
  listarItensQuerySchema,
} from './catalogo.schema.js';

const PRECO = 15_000;
const PRECO_FRACIONADO = 10.5;
const ACIMA_DO_INTEGER = 2_147_483_648;
const LIMITE = 10;

describe('criarItemBodySchema', () => {
  it('só o nome: sem descrição, sob consulta e ativo', () => {
    expect(criarItemBodySchema.parse({ nome: '  Consultoria ' })).toEqual({
      nome: 'Consultoria',
      descricao: null,
      preco: null,
      ativo: true,
    });
  });

  it('preço sem "aPartirDe" assume false; descrição vazia vira null', () => {
    expect(
      criarItemBodySchema.parse({ nome: 'A', descricao: '  ', preco: { centavos: PRECO } }),
    ).toMatchObject({ descricao: null, preco: { centavos: PRECO, aPartirDe: false } });
  });

  it('aceita preço zero', () => {
    expect(criarItemBodySchema.safeParse({ nome: 'A', preco: { centavos: 0 } }).success).toBe(true);
  });

  it.each([
    ['nome vazio', { nome: '   ' }],
    ['nome longo demais', { nome: 'a'.repeat(LIMITES_CATALOGO.NOME_MAXIMO + 1) }],
    ['preço negativo', { nome: 'A', preco: { centavos: -1 } }],
    ['preço fracionado', { nome: 'A', preco: { centavos: PRECO_FRACIONADO } }],
    ['preço acima do INTEGER', { nome: 'A', preco: { centavos: ACIMA_DO_INTEGER } }],
    ['preço como texto', { nome: 'A', preco: { centavos: '100' } }],
    ['preço sem centavos', { nome: 'A', preco: { aPartirDe: true } }],
    ['campo extra', { nome: 'A', tenantId: 'x' }],
    [
      'descrição longa demais',
      { nome: 'A', descricao: 'a'.repeat(LIMITES_CATALOGO.DESCRICAO_MAXIMA + 1) },
    ],
  ])('rejeita %s', (_, corpo) => {
    expect(criarItemBodySchema.safeParse(corpo).success).toBe(false);
  });
});

describe('editarItemBodySchema', () => {
  it('aceita só um campo e não preenche os outros', () => {
    expect(editarItemBodySchema.parse({ ativo: false })).toEqual({ ativo: false });
  });

  it('preco: null é "sob consulta", diferente de ausente', () => {
    expect(editarItemBodySchema.parse({ preco: null })).toEqual({ preco: null });
  });

  it('corpo vazio → erro', () => {
    expect(editarItemBodySchema.safeParse({}).success).toBe(false);
  });
});

describe('listarItensQuerySchema', () => {
  it('padrões: limite 200, sem filtro de ativo', () => {
    expect(listarItensQuerySchema.parse({})).toEqual({
      busca: undefined,
      ativo: undefined,
      limite: LIMITES_CATALOGO.LIMITE_PADRAO,
    });
  });

  it('converte ativo e limite da query string', () => {
    expect(listarItensQuerySchema.parse({ ativo: 'false', limite: '10', busca: ' x ' })).toEqual({
      busca: 'x',
      ativo: false,
      limite: LIMITE,
    });
  });

  it.each([{ limite: '201' }, { limite: '0' }, { ativo: 'talvez' }])('rejeita %o', (query) => {
    expect(listarItensQuerySchema.safeParse(query).success).toBe(false);
  });
});
