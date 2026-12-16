import { describe, expect, it } from 'vitest';

import {
  camposQueMudaram,
  colunasDoCorpo,
  composicaoDaLinha,
  especialVigente,
  estruturaParaOBot,
  formatarItemEstruturado,
  precoVigente,
} from './catalogo-estruturado-formato.service.js';

const FRACIONADO = 1.5;
const TOTAL_COMPOSICAO = 2;
const ID = '00000000-0000-4000-8000-000000000001';
const USUARIO = '00000000-0000-4000-8000-000000000009';
const PRECO = 15_000;
const PRECO_ESPECIAL = 12_000;
const ORDEM = 4;
const VERSAO = 7;
const PRAZO_VALOR = 5;
const QUANTIDADE = 2;
const ADICIONAL = 5000;
const CRIADO = new Date('2026-12-01T10:00:00.000Z');
const ATUALIZADO = new Date('2026-12-02T10:00:00.000Z');
const AGORA = new Date('2026-12-15T12:00:00.000Z');
const INICIO = '2026-12-10T00:00:00.000Z';
const FIM = '2026-12-20T00:00:00.000Z';

/** Linha de antes da migration 0090: só as colunas originais. */
const linhaLegada = (extra = {}) => ({
  id: ID,
  nome: 'Consultoria',
  descricao: 'Hora técnica',
  preco_centavos: PRECO,
  a_partir_de: true,
  ativo: true,
  created_at: CRIADO,
  updated_at: ATUALIZADO,
  ...extra,
});

const linhaCompleta = (extra = {}) =>
  linhaLegada({
    tipo: 'servico',
    codigo: 'CON-1',
    categoria: 'Serviços',
    descricao_curta: 'Resumo',
    unidade: 'hora',
    preco_especial_centavos: PRECO_ESPECIAL,
    preco_especial_inicio: new Date(INICIO),
    preco_especial_fim: new Date(FIM),
    composicao: [
      { nome: 'Visita', inclusao: 'incluso', quantidade: QUANTIDADE },
      { nome: 'Relatório', inclusao: 'opcional', precoAdicionalCentavos: ADICIONAL },
    ],
    prazo_texto: '5 dias úteis',
    prazo_valor: PRAZO_VALOR,
    prazo_unidade: 'dias',
    arquivado_em: ATUALIZADO,
    ordem: ORDEM,
    versao: VERSAO,
    updated_by: USUARIO,
    ...extra,
  });

describe('especialVigente', () => {
  it('sem especial: não vigente', () => {
    expect(especialVigente(null, AGORA)).toBe(false);
    expect(especialVigente(undefined, AGORA)).toBe(false);
  });

  it('sem datas: vigente', () => {
    expect(especialVigente({ centavos: 1, inicio: null, fim: null }, AGORA)).toBe(true);
  });

  it('antes do início: não vigente', () => {
    expect(especialVigente({ centavos: 1, inicio: '2026-12-16T00:00:00Z', fim: null }, AGORA)).toBe(
      false,
    );
  });

  it('depois do fim: não vigente', () => {
    expect(especialVigente({ centavos: 1, inicio: null, fim: '2026-12-14T00:00:00Z' }, AGORA)).toBe(
      false,
    );
  });

  it('exatamente no fim: não vigente; exatamente no início: vigente', () => {
    expect(especialVigente({ centavos: 1, inicio: null, fim: AGORA.toISOString() }, AGORA)).toBe(
      false,
    );

    expect(especialVigente({ centavos: 1, inicio: AGORA.toISOString(), fim: null }, AGORA)).toBe(
      true,
    );
  });

  it('dentro da janela: vigente', () => {
    expect(especialVigente({ centavos: 1, inicio: INICIO, fim: FIM }, AGORA)).toBe(true);
  });
});

describe('precoVigente', () => {
  const preco = { centavos: PRECO, aPartirDe: true };

  it('sem preço: null (sob consulta), mesmo com especial', () => {
    expect(precoVigente(null, { centavos: 1, inicio: null, fim: null }, AGORA)).toBeNull();
  });

  it('especial vigente troca o centavo, zera aPartirDe e marca especial', () => {
    expect(
      precoVigente(preco, { centavos: PRECO_ESPECIAL, inicio: INICIO, fim: FIM }, AGORA),
    ).toEqual({ centavos: PRECO_ESPECIAL, aPartirDe: false, especial: true });
  });

  it('sem especial ou fora da vigência: o normal', () => {
    const esperado = { centavos: PRECO, aPartirDe: true, especial: false };

    expect(precoVigente(preco, null, AGORA)).toEqual(esperado);

    expect(precoVigente(preco, { centavos: 1, inicio: null, fim: FIM }, new Date(FIM))).toEqual(
      esperado,
    );
  });
});

describe('formatarItemEstruturado', () => {
  it('linha LEGADA (só colunas da 0090) sai com os padrões', () => {
    expect(formatarItemEstruturado(linhaLegada(), AGORA)).toEqual({
      id: ID,
      nome: 'Consultoria',
      tipo: 'produto',
      codigo: null,
      categoria: null,
      descricaoCurta: null,
      descricao: 'Hora técnica',
      preco: { centavos: PRECO, aPartirDe: true },
      moeda: 'BRL',
      unidade: null,
      precoEspecial: null,
      precoVigente: { centavos: PRECO, aPartirDe: true, especial: false },
      composicao: [],
      prazo: null,
      politicaPreco: 'mostrar',
      midias: [],
      ativo: true,
      arquivado: false,
      arquivadoEm: null,
      ordem: 0,
      versao: 1,
      atualizadoPor: null,
      criadoEm: CRIADO.toISOString(),
      atualizadoEm: ATUALIZADO.toISOString(),
    });
  });

  it('linha legada sem preço: sob consulta', () => {
    const item = formatarItemEstruturado(linhaLegada({ preco_centavos: null }), AGORA);

    expect(item.preco).toBeNull();
    expect(item.precoVigente).toBeNull();
  });

  it('linha completa: composição, prazo, especial vigente e arquivado_em', () => {
    const item = formatarItemEstruturado(linhaCompleta(), AGORA);

    expect(item).toMatchObject({
      tipo: 'servico',
      codigo: 'CON-1',
      categoria: 'Serviços',
      descricaoCurta: 'Resumo',
      unidade: 'hora',
      precoEspecial: { centavos: PRECO_ESPECIAL, inicio: INICIO, fim: FIM },
      precoVigente: { centavos: PRECO_ESPECIAL, aPartirDe: false, especial: true },
      composicao: [
        {
          nome: 'Visita',
          inclusao: 'incluso',
          precoAdicionalCentavos: null,
          quantidade: QUANTIDADE,
        },
        {
          nome: 'Relatório',
          inclusao: 'opcional',
          precoAdicionalCentavos: ADICIONAL,
          quantidade: null,
        },
      ],
      prazo: { texto: '5 dias úteis', valor: PRAZO_VALOR, unidade: 'dias' },
      arquivado: true,
      arquivadoEm: ATUALIZADO.toISOString(),
      ordem: ORDEM,
      versao: VERSAO,
      atualizadoPor: USUARIO,
    });
  });

  it('prazo só com texto: valor e unidade null; preço zero não é sob consulta', () => {
    const item = formatarItemEstruturado(
      linhaCompleta({ prazo_valor: null, prazo_unidade: null, preco_centavos: 0 }),
      AGORA,
    );

    expect(item.prazo).toEqual({ texto: '5 dias úteis', valor: null, unidade: null });
    expect(item.preco).toEqual({ centavos: 0, aPartirDe: true });
  });
});

describe('composicaoDaLinha', () => {
  it('descarta entradas inválidas e o que não é lista', () => {
    expect(composicaoDaLinha(null)).toEqual([]);
    expect(composicaoDaLinha({})).toEqual([]);

    expect(
      composicaoDaLinha([
        null,
        'texto',
        { nome: 1, inclusao: 'incluso' },
        { nome: 'Sem inclusão' },
        { nome: 'Inclusão estranha', inclusao: 'talvez' },
        {
          nome: 'Ok',
          inclusao: 'nao_incluso',
          quantidade: 'x',
          precoAdicionalCentavos: FRACIONADO,
        },
      ]),
    ).toEqual([
      { nome: 'Ok', inclusao: 'nao_incluso', precoAdicionalCentavos: null, quantidade: null },
    ]);
  });
});

describe('estruturaParaOBot', () => {
  it('linha sem `versao` (legada): objeto vazio', () => {
    expect(estruturaParaOBot(linhaLegada(), AGORA)).toEqual({});
  });

  it('só o tipo quando o resto está vazio; omite nulos e composição vazia', () => {
    expect(estruturaParaOBot(linhaLegada({ versao: 1 }), AGORA)).toEqual({ tipo: 'produto' });
  });

  it('com especial vigente: preco vira o especial, precoCheio e especialAte', () => {
    const extra = estruturaParaOBot(linhaCompleta(), AGORA);

    expect(extra).toMatchObject({
      tipo: 'servico',
      preco: { centavos: PRECO_ESPECIAL, aPartirDe: false },
      precoCheio: PRECO,
      especialAte: FIM,
      categoria: 'Serviços',
      descricaoCurta: 'Resumo',
      unidade: 'hora',
      prazo: { texto: '5 dias úteis', valor: PRAZO_VALOR, unidade: 'dias' },
    });

    expect(extra.composicao).toHaveLength(TOTAL_COMPOSICAO);
  });

  it('especial fora da vigência: não mexe no preço', () => {
    const extra = estruturaParaOBot(linhaCompleta(), new Date('2027-01-01T00:00:00Z'));

    expect(extra).not.toHaveProperty('preco');
    expect(extra).not.toHaveProperty('precoCheio');
    expect(extra).not.toHaveProperty('especialAte');
  });
});

describe('colunasDoCorpo', () => {
  const corpo = {
    nome: 'Plano',
    tipo: 'servico',
    codigo: 'P-1',
    preco: { centavos: PRECO, aPartirDe: true },
    precoEspecial: { centavos: PRECO_ESPECIAL, inicio: INICIO, fim: null },
    composicao: [
      { nome: 'A', inclusao: 'incluso', precoAdicionalCentavos: null, quantidade: null },
    ],
    prazo: { texto: 'x', valor: PRAZO_VALOR, unidade: 'dias' },
    ativo: false,
    ordem: ORDEM,
  };

  it('mapeia o corpo nas colunas, com composição em JSON', () => {
    expect(colunasDoCorpo(corpo)).toEqual({
      nome: 'Plano',
      tipo: 'servico',
      codigo: 'P-1',
      categoria: null,
      descricaoCurta: null,
      descricao: null,
      precoCentavos: PRECO,
      aPartirDe: true,
      unidade: null,
      especialCentavos: PRECO_ESPECIAL,
      especialInicio: INICIO,
      especialFim: null,
      composicao: JSON.stringify(corpo.composicao),
      prazoTexto: 'x',
      prazoValor: PRAZO_VALOR,
      prazoUnidade: 'dias',
      politicaPreco: null,
      midias: null,
      ativo: false,
      ordem: ORDEM,
    });
  });

  it('sem preço, especial nem prazo: nulos, aPartirDe false e composição "[]"', () => {
    expect(colunasDoCorpo({ nome: 'A', tipo: 'produto', ativo: true, ordem: 0 })).toMatchObject({
      precoCentavos: null,
      aPartirDe: false,
      especialCentavos: null,
      especialInicio: null,
      especialFim: null,
      composicao: '[]',
      prazoTexto: null,
      prazoValor: null,
      prazoUnidade: null,
    });
  });
});

describe('camposQueMudaram', () => {
  const antes = formatarItemEstruturado(linhaCompleta(), AGORA);

  it('sem item anterior: nada', () => {
    expect(camposQueMudaram(null, antes)).toEqual([]);
  });

  it('nada mudou: lista vazia (ignora versão e datas)', () => {
    expect(camposQueMudaram(antes, { ...antes, versao: VERSAO + 1, atualizadoEm: 'x' })).toEqual(
      [],
    );
  });

  it('devolve só os nomes dos campos que mudaram', () => {
    const depois = {
      ...antes,
      nome: 'Outro',
      preco: { centavos: 1, aPartirDe: false },
      composicao: [],
      ativo: false,
    };

    expect(camposQueMudaram(antes, depois)).toEqual(['nome', 'preco', 'composicao', 'ativo']);
  });
});

describe('política de preço e mídias (S2-AJ02)', () => {
  const FOTO = '00000000-0000-4000-8000-0000000000f1';

  it('linha antiga: política "mostrar" e sem mídias; o bot não recebe nada disso', () => {
    const item = formatarItemEstruturado(linhaLegada({ versao: 1 }), AGORA);

    expect(item).toMatchObject({ politicaPreco: 'mostrar', midias: [] });
    expect(estruturaParaOBot(linhaLegada({ versao: 1 }), AGORA)).toEqual({ tipo: 'produto' });
  });

  it('o bot recebe a política (fora a padrão) e as mídias', () => {
    const extra = estruturaParaOBot(
      linhaCompleta({ politica_preco: 'apos_diagnostico', midias: [FOTO] }),
      AGORA,
    );

    expect(extra).toMatchObject({ politicaPreco: 'apos_diagnostico', midias: [FOTO] });
    expect(extra.preco).toEqual({ centavos: PRECO_ESPECIAL, aPartirDe: false });
  });

  it('"ocultar": o valor não chega ao bot (preço, preço cheio e adicional dos opcionais)', () => {
    const extra = estruturaParaOBot(
      linhaCompleta({ politica_preco: 'ocultar', midias: [FOTO] }),
      AGORA,
    );

    expect(extra).toMatchObject({ politicaPreco: 'ocultar', preco: null, midias: [FOTO] });
    expect(extra).not.toHaveProperty('precoCheio');
    expect(extra).not.toHaveProperty('especialAte');
    expect(extra.composicao.every((c) => c.precoAdicionalCentavos === null)).toBe(true);
    expect(JSON.stringify(extra)).not.toContain(String(PRECO));
    expect(JSON.stringify(extra)).not.toContain(String(ADICIONAL));
  });

  it('colunasDoCorpo: ausente vira null (não mexe); presente passa', () => {
    expect(colunasDoCorpo({ nome: 'A', tipo: 'produto', ativo: true, ordem: 0 })).toMatchObject({
      politicaPreco: null,
      midias: null,
    });

    expect(
      colunasDoCorpo({ nome: 'A', tipo: 'produto', politicaPreco: 'ocultar', midias: [FOTO] }),
    ).toMatchObject({ politicaPreco: 'ocultar', midias: [FOTO] });
  });
});
