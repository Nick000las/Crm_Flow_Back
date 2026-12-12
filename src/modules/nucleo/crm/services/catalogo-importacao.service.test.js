import { describe, expect, it } from 'vitest';

import { LIMITES_CATALOGO_ESTRUTURADO as L } from '../constants.js';
import { itemEstruturadoSchema } from '../schemas/catalogo-estruturado.schema.js';
import {
  catalogoEmCsv,
  centavosEmReais,
  lerImportacao,
  reaisEmCentavos,
} from './catalogo-importacao.service.js';

const BOM = '﻿';
const MIL_E_DUZENTOS = 120_000;
const MIL_E_DUZENTOS_E_CINQUENTA = 120_050;
const DOZE_E_MEIO = 1250;
const VINTE_E_NOVE = 29;
const CENTO_E_QUINZE = 115;
const CINCO = 5;
const OITENTA = 8000;
const DEZ_REAIS = 1000;
const PRECO_ADICIONAL = 5000;
const ORDEM = 3;
const QUANTIDADE = 2;
const PRAZO_VALOR = 5;
const LINHAS_ACIMA = L.LINHAS_DA_IMPORTACAO + 1;
const NOVENTA_E_NOVE = 99;
const MIL_NOVECENTOS = 1999;
const TRES = 3;
const ID_A = '00000000-0000-4000-8000-0000000000a1';
const ID_B = '00000000-0000-4000-8000-0000000000b2';
const SEGUNDA_LINHA = 2;
const TERCEIRA_LINHA = 3;

const unica = (texto, existentes = []) => lerImportacao(texto, existentes).linhas[0];
const colunasDosErros = (linha) => linha.erros.map((erro) => erro.coluna);

describe('reaisEmCentavos', () => {
  it.each([
    ['1.200,00', MIL_E_DUZENTOS],
    ['1200,00', MIL_E_DUZENTOS],
    ['1200.00', MIL_E_DUZENTOS],
    ['1200', MIL_E_DUZENTOS],
    ['R$ 1.200,5', MIL_E_DUZENTOS_E_CINQUENTA],
    ['12,5', DOZE_E_MEIO],
    ['0,29', VINTE_E_NOVE],
    ['1,15', CENTO_E_QUINZE],
    ['0,00', 0],
  ])('%s → %i centavos', (texto, esperado) => {
    expect(reaisEmCentavos(texto)).toBe(esperado);
  });

  it.each(['abc', '', '12,345', '1.2.3', '-5', '12,5,1'])('"%s" não é valor: NaN', (texto) => {
    expect(reaisEmCentavos(texto)).toBeNaN();
  });
});

describe('centavosEmReais', () => {
  it.each([
    [MIL_E_DUZENTOS, '1200,00'],
    [MIL_E_DUZENTOS_E_CINQUENTA, '1200,50'],
    [CINCO, '0,05'],
    [0, '0,00'],
    [CENTO_E_QUINZE, '1,15'],
  ])('%i → %s', (centavos, esperado) => {
    expect(centavosEmReais(centavos)).toBe(esperado);
  });

  it('ida e volta sem erro de ponto flutuante', () => {
    for (const centavos of [VINTE_E_NOVE, CENTO_E_QUINZE, 1, NOVENTA_E_NOVE, MIL_NOVECENTOS]) {
      expect(reaisEmCentavos(centavosEmReais(centavos))).toBe(centavos);
    }
  });
});

describe('lerImportacao: formato', () => {
  it.each([
    ['ponto e vírgula', 'nome;preco\nPlano;1.200,00'],
    ['vírgula', 'nome,preco\nPlano,"1.200,00"'],
    ['TAB (tabela colada)', 'nome\tpreco\nPlano\t1.200,00'],
    ['CRLF', 'nome;preco\r\nPlano;1.200,00\r\n'],
    ['BOM', `${BOM}nome;preco\nPlano;1.200,00`],
  ])('separador/forma: %s', (_nome, texto) => {
    const { erroGeral, linhas } = lerImportacao(texto, []);

    expect(erroGeral).toBeNull();
    expect(linhas).toHaveLength(1);

    expect(linhas[0]).toMatchObject({
      acao: 'criar',
      nome: 'Plano',
      item: { nome: 'Plano', preco: { centavos: MIL_E_DUZENTOS, aPartirDe: false } },
    });
  });

  it('aspas com `;` e aspas duplas dentro', () => {
    const linha = unica('nome;descricao\n"Plano; premium";"Diz ""olá""; e pronto"');

    expect(linha.item).toMatchObject({ nome: 'Plano; premium', descricao: 'Diz "olá"; e pronto' });
  });

  it('cabeçalho com acentos e apelidos', () => {
    const lida = lerImportacao('Produto;Preço;SKU;Não inclusos\nPlano;10,00;PL-1;Frete', []);

    expect(lida.colunasReconhecidas).toEqual(['nome', 'preco', 'codigo', 'nao_inclusos']);

    expect(lida.linhas[0].item).toMatchObject({
      nome: 'Plano',
      codigo: 'PL-1',
      preco: { centavos: DEZ_REAIS },
      composicao: [{ nome: 'Frete', inclusao: 'nao_incluso' }],
    });
  });

  it('lista as colunas ignoradas', () => {
    const lida = lerImportacao('nome;Observação interna;preco;Fornecedor\nA;x;1,00;y', []);

    expect(lida.colunasIgnoradas).toEqual(['Observação interna', 'Fornecedor']);
    expect(lida.colunasReconhecidas).toEqual(['nome', 'preco']);
  });

  it('linhas totalmente vazias são ignoradas e a numeração conta o cabeçalho', () => {
    const { linhas } = lerImportacao('nome\nA\n\n;\nB', []);

    expect(linhas.map((l) => [l.numero, l.nome])).toEqual([
      [SEGUNDA_LINHA, 'A'],
      [TERCEIRA_LINHA, 'B'],
    ]);
  });
});

describe('lerImportacao: erros gerais', () => {
  it('sem coluna nome: erroGeral e nenhuma linha', () => {
    const lida = lerImportacao('preco;sku\n10,00;A', []);

    expect(lida.erroGeral).toMatch(/nome/u);
    expect(lida.linhas).toEqual([]);
    expect(lida.colunasReconhecidas).toEqual(['preco', 'codigo']);
  });

  it('texto vazio ou só espaços: erroGeral', () => {
    expect(lerImportacao('', []).erroGeral).toBeTruthy();
    expect(lerImportacao('  \n ', []).erroGeral).toBeTruthy();
  });

  it('só o cabeçalho: erroGeral', () => {
    expect(lerImportacao('nome;preco', []).erroGeral).toBeTruthy();
  });

  it('500 linhas passam; 501 viram erroGeral', () => {
    const corpo = (quantidade) =>
      `nome\n${Array.from({ length: quantidade }, (_, i) => `Item ${i}`).join('\n')}`;

    const noLimite = lerImportacao(corpo(L.LINHAS_DA_IMPORTACAO), []);
    const acima = lerImportacao(corpo(LINHAS_ACIMA), []);

    expect(noLimite.erroGeral).toBeNull();
    expect(noLimite.linhas).toHaveLength(L.LINHAS_DA_IMPORTACAO);
    expect(acima.erroGeral).toMatch(/501/u);
    expect(acima.linhas).toEqual([]);
  });
});

describe('lerImportacao: erros por linha', () => {
  it('preço inválido: acao erro na coluna preco, sem item', () => {
    const linha = unica('nome;preco\nPlano;abc');

    expect(linha.acao).toBe('erro');
    expect(linha.item).toBeNull();
    expect(colunasDosErros(linha)).toContain('preco');
  });

  it('um erro só por coluna: preço "abc" não repete o erro do schema', () => {
    expect(colunasDosErros(unica('nome;preco\nPlano;abc')).filter((c) => c === 'preco')).toEqual([
      'preco',
    ]);
  });

  it('opcional sem preço entre parênteses: erro na coluna opcionais', () => {
    const linha = unica('nome;opcionais\nPlano;Suporte');

    expect(linha.acao).toBe('erro');
    expect(colunasDosErros(linha)).toContain('opcionais');
    expect(linha.erros[0].mensagem).toMatch(/Suporte/u);
  });

  it('nome vazio, tipo inválido e "ativo" inválido apontam a coluna', () => {
    expect(colunasDosErros(unica('nome;preco\n;1,00'))).toContain('nome');
    expect(colunasDosErros(unica('nome;tipo\nA;pacote'))).toContain('tipo');
    expect(colunasDosErros(unica('nome;ativo\nA;talvez'))).toContain('ativo');
  });

  it('data inválida: erro na coluna da data', () => {
    const linha = unica('nome;preco;preco_especial;especial_inicio\nA;10,00;5,00;amanhã');

    expect(colunasDosErros(linha)).toContain('especial_inicio');
  });

  it('preço especial maior que o normal: erro em preco_especial', () => {
    const linha = unica('nome;preco;preco_especial\nA;10,00;20,00');

    expect(colunasDosErros(linha)).toContain('preco_especial');
  });

  it('prazo_valor sem unidade: erro em prazo_unidade', () => {
    const linha = unica('nome;prazo;prazo_valor\nA;5 dias;5');

    expect(colunasDosErros(linha)).toContain('prazo_unidade');
  });

  it('linha repetida no arquivo (mesmo nome, sem acento nem caixa): erro na repetida', () => {
    const { linhas } = lerImportacao('nome\nPlano\nplano', []);

    expect(linhas.map((l) => l.acao)).toEqual(['criar', 'erro']);
    expect(linhas[1].erros[0]).toMatchObject({ coluna: 'nome' });
    expect(linhas[1].erros[0].mensagem).toContain(`linha ${SEGUNDA_LINHA}`);
  });

  it('repetição por código aponta a coluna codigo', () => {
    const { linhas } = lerImportacao('nome;codigo\nA;X-1\nB;x-1', []);

    expect(linhas[1].acao).toBe('erro');
    expect(colunasDosErros(linhas[1])).toEqual(['codigo']);
  });

  it('código casa com o item A mas o nome é do item B: erro', () => {
    const existentes = [
      { id: ID_A, nome: 'Alfa', codigo: 'A-1' },
      { id: ID_B, nome: 'Beta', codigo: null },
    ];
    const linha = unica('nome;codigo\nBeta;A-1', existentes);

    expect(linha.acao).toBe('erro');
    expect(colunasDosErros(linha)).toEqual(['nome']);
    expect(linha.erros[0].mensagem).toContain('Beta');
  });
});

describe('lerImportacao: conversões', () => {
  it('`2x Nome` vira quantidade; sem prefixo, quantidade null', () => {
    const linha = unica('nome;inclusos\nKit;2x Cabo | Manual');

    expect(linha.item.composicao).toEqual([
      { nome: 'Cabo', inclusao: 'incluso', precoAdicionalCentavos: null, quantidade: QUANTIDADE },
      { nome: 'Manual', inclusao: 'incluso', precoAdicionalCentavos: null, quantidade: null },
    ]);
  });

  it('opcionais com preço: "Nome (+50,00) | Outro (+10)"', () => {
    const linha = unica('nome;opcionais\nKit;Suporte (+50,00) | 3x Extra (+R$ 10)');

    expect(linha.item.composicao).toEqual([
      {
        nome: 'Suporte',
        inclusao: 'opcional',
        precoAdicionalCentavos: PRECO_ADICIONAL,
        quantidade: null,
      },
      { nome: 'Extra', inclusao: 'opcional', precoAdicionalCentavos: DEZ_REAIS, quantidade: TRES },
    ]);
  });

  it('datas DD/MM/AAAA e AAAA-MM-DD viram o início do dia em Brasília', () => {
    const linha = unica(
      'nome;preco;preco_especial;especial_inicio;especial_fim\nA;100,00;80,00;01/12/2026;2026-12-31',
    );

    expect(linha.item.precoEspecial).toEqual({
      centavos: OITENTA,
      inicio: '2026-12-01T00:00:00-03:00',
      fim: '2026-12-31T00:00:00-03:00',
    });
  });

  it('data e hora ISO completa também é aceita e normalizada', () => {
    const linha = unica(
      'nome;preco;preco_especial;especial_inicio\nA;100,00;80,00;2026-12-13T06:28:49.718Z',
    );

    expect(linha.item.precoEspecial.inicio).toBe('2026-12-13T06:28:49.718Z');
  });

  it('tipo serviço (com acento), a_partir_de, ativo não, ordem e prazo por extenso', () => {
    const linha = unica(
      'nome;tipo;preco;a_partir_de;ativo;ordem;prazo;prazo_valor;prazo_unidade\n' +
        `A;Serviço;10,00;sim;não;${ORDEM};5 dias;${PRAZO_VALOR};dia`,
    );

    expect(linha.item).toMatchObject({
      tipo: 'servico',
      preco: { centavos: DEZ_REAIS, aPartirDe: true },
      ativo: false,
      ordem: ORDEM,
      prazo: { texto: '5 dias', valor: PRAZO_VALOR, unidade: 'dias' },
    });
  });

  it('preço vazio = sob consulta; tipo vazio = produto; ativo vazio = sim', () => {
    expect(unica('nome;preco;tipo;ativo\nA;;;').item).toMatchObject({
      preco: null,
      tipo: 'produto',
      ativo: true,
    });
  });
});

describe('lerImportacao: casamento com existentes', () => {
  const existentes = [
    { id: ID_A, nome: 'Alfa', codigo: 'A-1' },
    { id: ID_B, nome: 'Beta', codigo: null },
  ];

  it('por código: atualizar + alvoId (sem diferenciar caixa)', () => {
    const linha = unica('nome;codigo\nAlfa renomeado;a-1', existentes);

    expect(linha).toMatchObject({ acao: 'atualizar', alvoId: ID_A });
  });

  it('sem código: por nome, sem diferenciar caixa nem acento', () => {
    expect(unica('nome\nBÊTA', [{ id: ID_B, nome: 'Beta', codigo: null }])).toMatchObject({
      acao: 'atualizar',
      alvoId: ID_B,
    });

    expect(unica('nome\nbeta', existentes)).toMatchObject({ acao: 'atualizar', alvoId: ID_B });
  });

  it('nome novo: criar, sem alvoId', () => {
    expect(unica('nome\nGama', existentes)).toMatchObject({ acao: 'criar', alvoId: null });
  });
});

describe('catalogoEmCsv ↔ lerImportacao', () => {
  const corpo = (extra) => itemEstruturadoSchema.parse({ tipo: 'produto', ...extra });
  const itens = [
    corpo({ nome: 'Simples' }),
    corpo({
      nome: 'Completo; com "aspas"',
      tipo: 'servico',
      codigo: 'CP-1',
      categoria: 'Mensal',
      descricaoCurta: 'Resumo',
      descricao: 'Linha 1\nLinha 2; com ponto e vírgula',
      preco: { centavos: MIL_E_DUZENTOS_E_CINQUENTA, aPartirDe: true },
      unidade: 'hora',
      precoEspecial: {
        centavos: OITENTA,
        inicio: '2026-12-01T00:00:00-03:00',
        fim: '2026-12-31T00:00:00-03:00',
      },
      composicao: [
        { nome: 'Visita', inclusao: 'incluso', quantidade: QUANTIDADE },
        { nome: 'Relatório', inclusao: 'incluso' },
        { nome: 'Suporte', inclusao: 'opcional', precoAdicionalCentavos: PRECO_ADICIONAL },
        { nome: 'Gratuito', inclusao: 'opcional', precoAdicionalCentavos: 0 },
        { nome: 'Frete', inclusao: 'nao_incluso', quantidade: 1 },
      ],
      prazo: { texto: '5 dias úteis', valor: PRAZO_VALOR, unidade: 'dias' },
      ativo: false,
      ordem: ORDEM,
    }),
    corpo({ nome: 'Só texto de prazo', prazo: { texto: 'Sob agenda' }, preco: { centavos: 0 } }),
  ];

  it('o CSV tem BOM, cabeçalho e uma linha por item', () => {
    const csv = catalogoEmCsv(itens);

    expect(csv.startsWith(`${BOM}nome;tipo;codigo;`)).toBe(true);
    expect(csv.endsWith('\n')).toBe(true);
  });

  it('exportar e reimportar devolve os mesmos itens, sem perda', () => {
    const lida = lerImportacao(catalogoEmCsv(itens), []);

    expect(lida.erroGeral).toBeNull();
    expect(lida.colunasIgnoradas).toEqual([]);
    expect(lida.linhas.map((l) => l.erros)).toEqual(itens.map(() => []));
    expect(lida.linhas.map((l) => l.item)).toEqual(itens);
  });

  it('exporta AAAA-MM-DD só à meia-noite de Brasília; senão a ISO completa, e a hora volta', () => {
    const inicio = '2026-12-13T06:28:49.718Z';
    const item = corpo({
      nome: 'Com hora',
      preco: { centavos: MIL_E_DUZENTOS },
      precoEspecial: { centavos: OITENTA, inicio, fim: '2026-12-31T00:00:00-03:00' },
    });
    const csv = catalogoEmCsv([item]);

    expect(csv).toContain(inicio);
    expect(csv).toContain(';2026-12-31;');

    const { precoEspecial } = lerImportacao(csv, []).linhas[0].item;

    expect(precoEspecial.inicio).toBe(inicio);
    expect(Date.parse(precoEspecial.fim)).toBe(Date.parse('2026-12-31T00:00:00-03:00'));
  });

  it('catálogo vazio exporta só o cabeçalho', () => {
    expect(catalogoEmCsv([]).trim().split('\n')).toHaveLength(1);
  });
});
