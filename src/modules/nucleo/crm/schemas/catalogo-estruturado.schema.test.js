import { describe, expect, it } from 'vitest';

import { LIMITES_CATALOGO, LIMITES_CATALOGO_ESTRUTURADO as L } from '../constants.js';
import {
  importacaoBodySchema,
  itemEstruturadoIdSchema,
  itemEstruturadoSchema,
  listarEstruturadosQuerySchema,
  listarItensDoCatalogoSchema,
  salvarItemEstruturadoSchema,
} from './catalogo-estruturado.schema.js';

const PRECO = 15_000;
const PRECO_ESPECIAL = 12_000;
const PRECO_FRACIONADO = 12.5;
const PRECO_NEGATIVO = -1;
const QUANTIDADE_ACIMA = 10_000;
const COMPONENTES_ACIMA = 31;
const LIMITE_ACIMA = 501;
const LIMITE_PEDIDO = 25;
const VERSAO = 3;
const PRAZO_VALOR = 5;
const ID = '00000000-0000-4000-8000-000000000001';
const INICIO = '2026-12-01T00:00:00-03:00';
const FIM = '2026-12-31T00:00:00-03:00';

const base = (extra = {}) => ({ nome: 'Plano', tipo: 'servico', ...extra });
const issues = (resultado) =>
  resultado.error.issues.map((problema) => [problema.path.join('.'), problema.message]);
const caminhos = (resultado) => issues(resultado).map(([caminho]) => caminho);
const componente = (extra = {}) => ({ nome: 'Suporte', inclusao: 'incluso', ...extra });

describe('itemEstruturadoSchema: padrões', () => {
  it('item mínimo: assume moeda BRL, composição vazia, ativo e ordem 0', () => {
    expect(itemEstruturadoSchema.parse({ nome: ' Plano ', tipo: 'produto' })).toEqual({
      nome: 'Plano',
      tipo: 'produto',
      codigo: null,
      categoria: null,
      descricaoCurta: null,
      descricao: null,
      preco: null,
      moeda: 'BRL',
      unidade: null,
      precoEspecial: null,
      composicao: [],
      prazo: null,
      ativo: true,
      ordem: 0,
    });
  });

  it('sem tipo ou com tipo inválido falha', () => {
    expect(itemEstruturadoSchema.safeParse({ nome: 'A' }).success).toBe(false);
    expect(itemEstruturadoSchema.safeParse(base({ tipo: 'pacote' })).success).toBe(false);
  });

  it('rejeita moeda diferente de BRL e campos desconhecidos', () => {
    expect(itemEstruturadoSchema.safeParse(base({ moeda: 'USD' })).success).toBe(false);
    expect(itemEstruturadoSchema.safeParse(base({ extra: 1 })).success).toBe(false);
  });

  it('texto vazio vira null', () => {
    expect(itemEstruturadoSchema.parse(base({ codigo: '  ', categoria: '' }))).toMatchObject({
      codigo: null,
      categoria: null,
    });
  });
});

describe('itemEstruturadoSchema: preço', () => {
  it('aceita centavos inteiros, inclusive zero, e assume aPartirDe false', () => {
    expect(itemEstruturadoSchema.parse(base({ preco: { centavos: PRECO } })).preco).toEqual({
      centavos: PRECO,
      aPartirDe: false,
    });

    expect(itemEstruturadoSchema.safeParse(base({ preco: { centavos: 0 } })).success).toBe(true);
  });

  it.each([
    ['fracionado', PRECO_FRACIONADO],
    ['negativo', PRECO_NEGATIVO],
    ['acima do INTEGER', LIMITES_CATALOGO.PRECO_MAXIMO_CENTAVOS + 1],
  ])('rejeita preço %s', (_nome, centavos) => {
    expect(itemEstruturadoSchema.safeParse(base({ preco: { centavos } })).success).toBe(false);
  });

  it('aPartirDe: true é mantido', () => {
    expect(
      itemEstruturadoSchema.parse(base({ preco: { centavos: PRECO, aPartirDe: true } })).preco,
    ).toEqual({ centavos: PRECO, aPartirDe: true });
  });

  it('preço null = sob consulta', () => {
    expect(itemEstruturadoSchema.parse(base({ preco: null })).preco).toBeNull();
  });
});

describe('itemEstruturadoSchema: preço especial', () => {
  const preco = { centavos: PRECO };

  it('válido: menor que o normal, fim depois do início', () => {
    const resultado = itemEstruturadoSchema.safeParse(
      base({ preco, precoEspecial: { centavos: PRECO_ESPECIAL, inicio: INICIO, fim: FIM } }),
    );

    expect(resultado.success).toBe(true);
  });

  it('sem datas vale (início e fim null)', () => {
    expect(
      itemEstruturadoSchema.parse(base({ preco, precoEspecial: { centavos: PRECO_ESPECIAL } }))
        .precoEspecial,
    ).toEqual({ centavos: PRECO_ESPECIAL, inicio: null, fim: null });
  });

  it('exige preço normal', () => {
    const resultado = itemEstruturadoSchema.safeParse(
      base({ precoEspecial: { centavos: PRECO_ESPECIAL } }),
    );

    expect(resultado.success).toBe(false);
    expect(caminhos(resultado)).toContain('precoEspecial.centavos');
  });

  it.each([PRECO, PRECO + 1])('precisa ser menor que o normal (%i)', (centavos) => {
    const resultado = itemEstruturadoSchema.safeParse(base({ preco, precoEspecial: { centavos } }));

    expect(resultado.success).toBe(false);
    expect(caminhos(resultado)).toContain('precoEspecial.centavos');
  });

  it.each([FIM, INICIO])('fim (%s) não pode ser igual nem anterior ao início', (fim) => {
    const resultado = itemEstruturadoSchema.safeParse(
      base({ preco, precoEspecial: { centavos: PRECO_ESPECIAL, inicio: FIM, fim } }),
    );

    expect(resultado.success).toBe(false);
    expect(caminhos(resultado)).toContain('precoEspecial.fim');
  });

  it.each(['amanhã', '2026-12-01', '2026-13-45T00:00:00Z'])('data inválida %s', (inicio) => {
    const resultado = itemEstruturadoSchema.safeParse(
      base({ preco, precoEspecial: { centavos: PRECO_ESPECIAL, inicio } }),
    );

    expect(resultado.success).toBe(false);
    expect(caminhos(resultado)).toContain('precoEspecial.inicio');
  });
});

describe('itemEstruturadoSchema: composição', () => {
  it('opcional exige o preço adicional; zero vale', () => {
    const sem = itemEstruturadoSchema.safeParse(
      base({ composicao: [componente({ inclusao: 'opcional' })] }),
    );

    expect(sem.success).toBe(false);
    expect(caminhos(sem)).toContain('composicao.0.precoAdicionalCentavos');

    const zero = itemEstruturadoSchema.safeParse(
      base({ composicao: [componente({ inclusao: 'opcional', precoAdicionalCentavos: 0 })] }),
    );

    expect(zero.success).toBe(true);
  });

  it.each(['incluso', 'nao_incluso'])('%s rejeita preço adicional', (inclusao) => {
    const resultado = itemEstruturadoSchema.safeParse(
      base({ composicao: [componente({ inclusao, precoAdicionalCentavos: PRECO })] }),
    );

    expect(resultado.success).toBe(false);
    expect(caminhos(resultado)).toContain('composicao.0.precoAdicionalCentavos');
  });

  it('incluso sem preço e sem quantidade assume null nos dois', () => {
    expect(itemEstruturadoSchema.parse(base({ composicao: [componente()] })).composicao).toEqual([
      { nome: 'Suporte', inclusao: 'incluso', precoAdicionalCentavos: null, quantidade: null },
    ]);
  });

  it('quantidade vai de 1 a 9999', () => {
    const com = (quantidade) =>
      itemEstruturadoSchema.safeParse(base({ composicao: [componente({ quantidade })] })).success;

    expect(com(1)).toBe(true);
    expect(com(L.QUANTIDADE_MAXIMA)).toBe(true);
    expect(com(0)).toBe(false);
    expect(com(QUANTIDADE_ACIMA)).toBe(false);
    expect(com(PRECO_FRACIONADO)).toBe(false);
  });

  it('inclusão desconhecida falha', () => {
    expect(
      itemEstruturadoSchema.safeParse(base({ composicao: [componente({ inclusao: 'talvez' })] }))
        .success,
    ).toBe(false);
  });

  it('nome repetido sem diferenciar maiúscula nem acento: erro em composicao.1.nome', () => {
    const resultado = itemEstruturadoSchema.safeParse(
      base({
        composicao: [
          componente({ nome: 'Ar-condicionado' }),
          componente({
            nome: ' ar-condicionado ',
            inclusao: 'opcional',
            precoAdicionalCentavos: 0,
          }),
        ],
      }),
    );

    expect(resultado.success).toBe(false);
    expect(caminhos(resultado)).toEqual(['composicao.1.nome']);
  });

  it('acento também não diferencia: "Instalação" e "instalacao"', () => {
    const resultado = itemEstruturadoSchema.safeParse(
      base({
        composicao: [componente({ nome: 'Instalação' }), componente({ nome: 'instalacao' })],
      }),
    );

    expect(caminhos(resultado)).toEqual(['composicao.1.nome']);
  });

  it('teto de 30 componentes: 30 passa, 31 falha', () => {
    const lista = (quantidade) =>
      Array.from({ length: quantidade }, (_, i) => componente({ nome: `Item ${i}` }));

    expect(
      itemEstruturadoSchema.safeParse(base({ composicao: lista(L.COMPONENTES_POR_ITEM) })).success,
    ).toBe(true);

    expect(
      itemEstruturadoSchema.safeParse(base({ composicao: lista(COMPONENTES_ACIMA) })).success,
    ).toBe(false);
  });
});

describe('itemEstruturadoSchema: prazo', () => {
  it('só o texto vale (valor e unidade null)', () => {
    expect(itemEstruturadoSchema.parse(base({ prazo: { texto: 'Sob agenda' } })).prazo).toEqual({
      texto: 'Sob agenda',
      valor: null,
      unidade: null,
    });
  });

  it('valor e unidade juntos valem', () => {
    expect(
      itemEstruturadoSchema.safeParse(
        base({ prazo: { texto: '5 dias', valor: PRAZO_VALOR, unidade: 'dias' } }),
      ).success,
    ).toBe(true);
  });

  it('valor sem unidade falha na unidade; unidade sem valor falha no valor', () => {
    const semUnidade = itemEstruturadoSchema.safeParse(
      base({ prazo: { texto: '5 dias', valor: PRAZO_VALOR } }),
    );
    const semValor = itemEstruturadoSchema.safeParse(
      base({ prazo: { texto: '5 dias', unidade: 'horas' } }),
    );

    expect(caminhos(semUnidade)).toContain('prazo.unidade');
    expect(caminhos(semValor)).toContain('prazo.valor');
  });

  it('unidade fora de dias/horas e texto vazio falham', () => {
    expect(
      itemEstruturadoSchema.safeParse(base({ prazo: { texto: 'x', valor: 1, unidade: 'meses' } }))
        .success,
    ).toBe(false);

    expect(itemEstruturadoSchema.safeParse(base({ prazo: { texto: '  ' } })).success).toBe(false);
  });
});

describe('itemEstruturadoSchema: limites de tamanho', () => {
  it.each([
    ['nome', LIMITES_CATALOGO.NOME_MAXIMO],
    ['codigo', L.CODIGO_MAXIMO],
    ['descricaoCurta', L.DESCRICAO_CURTA_MAXIMA],
  ])('%s aceita o máximo e rejeita um a mais', (campo, maximo) => {
    expect(itemEstruturadoSchema.safeParse(base({ [campo]: 'a'.repeat(maximo) })).success).toBe(
      true,
    );

    const resultado = itemEstruturadoSchema.safeParse(base({ [campo]: 'a'.repeat(maximo + 1) }));

    expect(resultado.success).toBe(false);
    expect(caminhos(resultado)).toEqual([campo]);
  });

  it('nome em branco falha', () => {
    expect(itemEstruturadoSchema.safeParse(base({ nome: '   ' })).success).toBe(false);
  });
});

describe('salvarItemEstruturadoSchema', () => {
  it('exige a versão', () => {
    const resultado = salvarItemEstruturadoSchema.safeParse(base());

    expect(resultado.success).toBe(false);
    expect(caminhos(resultado)).toEqual(['versao']);
  });

  it('com versão inteira e positiva passa; zero e fracionada falham', () => {
    expect(salvarItemEstruturadoSchema.parse(base({ versao: VERSAO })).versao).toBe(VERSAO);
    expect(salvarItemEstruturadoSchema.safeParse(base({ versao: 0 })).success).toBe(false);

    expect(salvarItemEstruturadoSchema.safeParse(base({ versao: PRECO_FRACIONADO })).success).toBe(
      false,
    );
  });

  it('aplica as mesmas regras cruzadas do item', () => {
    const resultado = salvarItemEstruturadoSchema.safeParse(
      base({ versao: 1, precoEspecial: { centavos: 1 } }),
    );

    expect(caminhos(resultado)).toContain('precoEspecial.centavos');
  });
});

describe('itemEstruturadoIdSchema', () => {
  it('exige uuid', () => {
    expect(itemEstruturadoIdSchema.safeParse({ id: ID }).success).toBe(true);
    expect(itemEstruturadoIdSchema.safeParse({ id: 'abc' }).success).toBe(false);
  });
});

describe('listarEstruturadosQuerySchema', () => {
  it('padrões: estado atuais e limite 500', () => {
    expect(listarEstruturadosQuerySchema.parse({})).toEqual({
      estado: 'atuais',
      limite: L.LISTA_MAXIMA,
    });
  });

  it('coage o limite de texto e aceita filtros', () => {
    expect(
      listarEstruturadosQuerySchema.parse({
        busca: ' plano ',
        tipo: 'servico',
        categoria: 'Mensal',
        estado: 'arquivados',
        limite: String(LIMITE_PEDIDO),
      }),
    ).toEqual({
      busca: 'plano',
      tipo: 'servico',
      categoria: 'Mensal',
      estado: 'arquivados',
      limite: LIMITE_PEDIDO,
    });
  });

  it('limite 500 passa; 501 e 0 falham', () => {
    expect(listarEstruturadosQuerySchema.safeParse({ limite: L.LISTA_MAXIMA }).success).toBe(true);
    expect(listarEstruturadosQuerySchema.safeParse({ limite: LIMITE_ACIMA }).success).toBe(false);
    expect(listarEstruturadosQuerySchema.safeParse({ limite: 0 }).success).toBe(false);
  });

  it.each([{ estado: 'talvez' }, { tipo: 'pacote' }])('rejeita %o', (query) => {
    expect(listarEstruturadosQuerySchema.safeParse(query).success).toBe(false);
  });
});

describe('importacaoBodySchema', () => {
  it('texto vazio ou ausente falha', () => {
    expect(importacaoBodySchema.safeParse({ texto: '' }).success).toBe(false);
    expect(importacaoBodySchema.safeParse({}).success).toBe(false);
  });

  it('texto acima de 500 mil caracteres falha; no limite passa', () => {
    expect(
      importacaoBodySchema.safeParse({ texto: 'a'.repeat(L.TEXTO_DA_IMPORTACAO) }).success,
    ).toBe(true);

    expect(
      importacaoBodySchema.safeParse({ texto: 'a'.repeat(L.TEXTO_DA_IMPORTACAO + 1) }).success,
    ).toBe(false);
  });
});

describe('listarItensDoCatalogoSchema', () => {
  it('sem entrada: { ativos: true }', () => {
    expect(listarItensDoCatalogoSchema.parse(undefined)).toEqual({ ativos: true });
    expect(listarItensDoCatalogoSchema.parse({})).toEqual({ ativos: true });
  });

  it('repassa ids e ativos false; rejeita ids não-uuid e mais de 500', () => {
    expect(listarItensDoCatalogoSchema.parse({ ids: [ID], ativos: false })).toEqual({
      ids: [ID],
      ativos: false,
    });

    expect(listarItensDoCatalogoSchema.safeParse({ ids: ['x'] }).success).toBe(false);

    expect(
      listarItensDoCatalogoSchema.safeParse({ ids: Array.from({ length: LIMITE_ACIMA }, () => ID) })
        .success,
    ).toBe(false);
  });
});

describe('itemEstruturadoSchema: política de preço e mídias (S2-AJ02)', () => {
  const FOTO = '00000000-0000-4000-8000-0000000000f1';
  const OUTRA = '00000000-0000-4000-8000-0000000000f2';
  const MIDIAS_ACIMA = 6;

  it('ausentes continuam ausentes (a importação e clientes antigos não zeram)', () => {
    const dados = itemEstruturadoSchema.parse(base());

    expect(dados.politicaPreco).toBeUndefined();
    expect(dados.midias).toBeUndefined();
  });

  it('aceita as três políticas e rejeita outra', () => {
    for (const politica of ['mostrar', 'apos_diagnostico', 'ocultar']) {
      expect(itemEstruturadoSchema.parse(base({ politicaPreco: politica })).politicaPreco).toBe(
        politica,
      );
    }

    expect(itemEstruturadoSchema.safeParse(base({ politicaPreco: 'esconder' })).success).toBe(
      false,
    );
  });

  it('mídias: até 5 ids, sem repetir e só uuid', () => {
    expect(itemEstruturadoSchema.parse(base({ midias: [FOTO, OUTRA] })).midias).toEqual([
      FOTO,
      OUTRA,
    ]);

    expect(itemEstruturadoSchema.safeParse(base({ midias: [FOTO, FOTO] })).success).toBe(false);
    expect(itemEstruturadoSchema.safeParse(base({ midias: ['x'] })).success).toBe(false);

    const demais = Array.from(
      { length: MIDIAS_ACIMA },
      (_, i) => `00000000-0000-4000-8000-00000000010${i}`,
    );

    expect(itemEstruturadoSchema.safeParse(base({ midias: demais })).success).toBe(false);
  });
});
