import { describe, expect, it } from 'vitest';

import { listarOportunidadesDaListaQuerySchema as schema } from './lista-oportunidades.schema.js';

const UUID = '0b6f0d5e-8f4a-4f6e-9a55-2d9b6f1c7a10';
const TAMANHO_PADRAO = 25;
const TAMANHO_MAXIMO = 100;
const PAGINA_TRES = 3;
const TAMANHO_ESCOLHIDO = 50;

describe('query da lista de oportunidades (S2-012)', () => {
  it('sem nada, usa os padrões: ativas, atualizadoEm desc, página 1 de 25', () => {
    expect(schema.parse({})).toEqual({
      situacao: 'ativas',
      ordem: 'atualizadoEm',
      direcao: 'desc',
      pagina: 1,
      tamanho: TAMANHO_PADRAO,
    });
  });

  it('parâmetro em branco vale como ausente (a URL do front pode deixá-lo vazio)', () => {
    const lida = schema.parse({ busca: '  ', etapa: '', pipelineId: '', ordem: '' });

    expect(lida.busca).toBeUndefined();
    expect(lida.etapa).toBeUndefined();
    expect(lida.pipelineId).toBeUndefined();
    expect(lida.ordem).toBe('atualizadoEm');
  });

  it('lê os filtros e coage página e tamanho que chegam como texto', () => {
    const lida = schema.parse({
      pipelineId: UUID,
      etapa: 'proposta',
      categoria: 'ganho',
      responsavelId: UUID,
      busca: ' ana ',
      situacao: 'arquivadas',
      ordem: 'ultimaInteracao',
      direcao: 'asc',
      pagina: '3',
      tamanho: '50',
    });

    expect(lida).toMatchObject({
      busca: 'ana',
      categoria: 'ganho',
      ordem: 'ultimaInteracao',
      pagina: PAGINA_TRES,
      tamanho: TAMANHO_ESCOLHIDO,
    });
  });

  it.each([
    ['pipelineId', 'abc'],
    ['responsavelId', 'abc'],
    ['categoria', 'aberta'],
    ['situacao', 'todas'],
    ['ordem', 'senha'],
    ['direcao', 'cima'],
    ['pagina', '0'],
    ['tamanho', String(TAMANHO_MAXIMO + 1)],
    ['tamanho', '1.5'],
  ])('recusa %s inválido (%s)', (chave, valor) => {
    expect(schema.safeParse({ [chave]: valor }).success).toBe(false);
  });
});

describe('filtros', () => {
  it('vem como JSON e vira objeto; vazio some', () => {
    expect(schema.parse({ filtros: '{"categoriaDaEtapa":["aberto"]}' }).filtros).toEqual({
      categoriaDaEtapa: ['aberto'],
    });

    expect(schema.parse({ filtros: '' }).filtros).toBeUndefined();
  });

  it('recusa o que não é objeto', () => {
    expect(schema.safeParse({ filtros: 'abc' }).success).toBe(false);
    expect(schema.safeParse({ filtros: '[1]' }).success).toBe(false);
  });
});
