/* eslint-disable no-magic-numbers -- percentuais, valores e dias de exemplo */
import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { opcoesDitas, pessoasDitas } from '#core/assistente/citacao.js';
import { campoNaoDito, textoDoCliente } from '#core/assistente/conversa.js';

import { COMISSAO } from '../constants.js';
import { alvoDaComissao } from './comissao-assistente.service.js';
import { custoDito, paraTodosDito, percentuaisDitos, vencimentosDitos } from './comissao-citacao.service.js';

/**
 * Frases reais contra o que o modelo possa ter preenchido (M7.4): em dinheiro, o que o cliente não
 * disse vira pergunta, e o que ele citou não pode sumir da regra.
 */

/** Um uuid fixo por nome (o schema da regra exige uuid). */
const idDe = (nome) => {
  const hex = createHash('md5').update(nome).digest('hex');

  return hex.replace(/^(.{8})(.{3}).(.{3}).(.{3})(.{12}).*$/u, '$1-$2a-4$3-8$4-$5');
};
const lista = (...nomes) => nomes.map((nome) => ({ id: idDe(nome), nome }));
const CONTEXTO = {
  profissionais: lista('Ana Souza', 'Bia Lima', 'Bia Rocha', 'Paula Reis', 'Carlos Melo', 'Carla Dias'),
  especialidades: lista('Ortodontia'),
  convenios: lista('Saúde X'),
  categorias: lista('Venda de serviço', 'Venda de produto', 'Consultas'),
  regras: [],
};
const VENCE_DIA_5 = { tipo: 'dia_do_mes_seguinte', dia: 5 };

/** `falas`: alternadas, a primeira do cliente. O campo perguntado, ou nulo se passa. */
function perguntado({ dados, citacoes, falas, acao = 'criar', id, regras = [] }) {
  const mensagens = falas.map((texto, i) => ({ autor: i % 2 ? 'assistente' : 'cliente', texto }));

  return (
    campoNaoDito(
      alvoDaComissao.decisivos({ acao, id, dados }, { ...CONTEXTO, regras }),
      citacoes,
      mensagens,
    )?.campo ?? null
  );
}

const conferir = (dados, fala, contexto = CONTEXTO, extra = { acao: 'criar' }) =>
  alvoDaComissao.conferir(
    'tenant',
    { ...extra, dados },
    contexto,
    textoDoCliente([{ autor: 'cliente', texto: fala }]),
  );

const DA_ANA = { profissionalId: idDe('Ana Souza'), percentual: 40, vencimento: VENCE_DIA_5 };
const CITA_ANA = { profissionalId: 'Ana', percentual: '40%', vencimento: 'dia 5' };

describe('comissão: o que o cliente disse', () => {
  it.each([
    ['tudo dito', DA_ANA, CITA_ANA, ['A Ana recebe 40%, paga todo dia 5 do mês seguinte'], null],
    ['sem vencimento', DA_ANA, { ...CITA_ANA, vencimento: 'Ana' }, ['A Ana recebe 40%'], 'vencimento'],
    ['outro percentual', DA_ANA, { ...CITA_ANA, percentual: '30%' }, ['A Ana recebe 30%, todo dia 5'], 'percentual'],
    [
      'a taxa do cartão não é a comissão',
      { ...DA_ANA, percentual: 3 },
      { ...CITA_ANA, percentual: '3%' },
      ['A Ana recebe 40% com taxa de 3% no crédito, todo dia 5'],
      'percentual',
    ],
    [
      'comissão e taxas na mesma frase',
      { ...DA_ANA, taxaCredito: 3, taxaDebito: 1.5 },
      { ...CITA_ANA, taxaCredito: '3% no crédito', taxaDebito: '1,5% no débito' },
      ['A Ana recebe 40%, tirando a taxa de 3% no crédito e 1,5% no débito, todo dia 5'],
      null,
    ],
    [
      'taxas trocadas',
      { ...DA_ANA, taxaCredito: 1.5, taxaDebito: 3 },
      { ...CITA_ANA, taxaCredito: '1,5% no débito', taxaDebito: '3% no crédito' },
      ['A Ana recebe 40%, tirando a taxa de 3% no crédito e 1,5% no débito, todo dia 5'],
      'taxaCredito',
    ],
    [
      'duas pessoas com percentuais diferentes: uma regra por vez',
      DA_ANA,
      CITA_ANA,
      ['Ana 40% e Bia Lima 30%, todo dia 5'],
      'profissionalId',
    ],
    [
      'há duas Bias',
      { ...DA_ANA, profissionalId: idDe('Bia Lima') },
      { ...CITA_ANA, profissionalId: 'Bia' },
      ['A Bia recebe 40%, todo dia 5'],
      'profissionalId',
    ],
    [
      'a resposta desfaz a dúvida',
      { ...DA_ANA, profissionalId: idDe('Bia Lima') },
      { ...CITA_ANA, profissionalId: 'Bia Lima' },
      ['A Bia recebe 40%, todo dia 5', 'Qual Bia?', 'Bia Lima'],
      null,
    ],
    [
      'regra para todos só se o cliente disse',
      { percentual: 10, vencimento: { tipo: 'mesmo_dia' } },
      { percentual: '10%', vencimento: 'mesmo dia' },
      ['Comissão de 10% paga no mesmo dia'],
      'limites',
    ],
    [
      'para todos, dito',
      { percentual: 10, vencimento: { tipo: 'mesmo_dia' } },
      { percentual: '10%', vencimento: 'mesmo dia', limites: 'todos' },
      ['10% para todos os vendedores, no mesmo dia'],
      null,
    ],
    [
      'valor fixo e dias depois',
      { valorFixoCentavos: 5000, categoriaId: idDe('Consultas'), vencimento: { tipo: 'dias_depois', dias: 15 } },
      { valorFixoCentavos: 'R$ 50', categoriaId: 'consulta', vencimento: '15 dias depois' },
      ['R$ 50 por consulta, 15 dias depois do pagamento'],
      null,
    ],
    [
      'valor fixo errado por cem vezes',
      { valorFixoCentavos: 50, categoriaId: idDe('Consultas'), vencimento: { tipo: 'dias_depois', dias: 15 } },
      { valorFixoCentavos: 'R$ 50', categoriaId: 'consulta', vencimento: '15 dias depois' },
      ['R$ 50 por consulta, 15 dias depois do pagamento'],
      'valorFixoCentavos',
    ],
    [
      'custo que o cliente não quer descontar',
      { ...DA_ANA, abaterCusto: true },
      { ...CITA_ANA, abaterCusto: 'custo' },
      ['A Ana recebe 40% sem descontar o custo, todo dia 5'],
      'abaterCusto',
    ],
    [
      'Paulo não é a Paula',
      { ...DA_ANA, profissionalId: idDe('Paula Reis') },
      { ...CITA_ANA, profissionalId: 'Paulo' },
      ['O Paulo recebe 40%, todo dia 5'],
      'profissionalId',
    ],
    [
      'Carlos não se confunde com a Carla',
      { ...DA_ANA, profissionalId: idDe('Carlos Melo') },
      { ...CITA_ANA, profissionalId: 'Carlos' },
      ['O Carlos recebe 40%, todo dia 5'],
      null,
    ],
    [
      '"todo dia 5" não quer dizer todos',
      { percentual: 10, vencimento: VENCE_DIA_5 },
      { percentual: '10%', vencimento: 'dia 5', limites: 'todo dia 5' },
      ['Comissão de 10%, todo dia 5'],
      'limites',
    ],
    [
      'a frase que a pergunta do custo pede',
      { ...DA_ANA, abaterCusto: true },
      { ...CITA_ANA, abaterCusto: 'descontar o custo' },
      ['A Ana recebe 40%, todo dia 5, sem esquecer do custo', 'E o custo?', 'descontar o custo'],
      null,
    ],
    ['sem percentual nem valor', { profissionalId: idDe('Ana Souza'), vencimento: VENCE_DIA_5 }, CITA_ANA, ['Comissão da Ana todo dia 5'], 'percentual'],
  ])('%s', (_nome, dados, citacoes, falas, esperado) => {
    expect(perguntado({ dados, citacoes, falas })).toBe(esperado);
  });

  const regras = [
    { id: 'r1', nome: 'Comissão da Ana', dados: { limites: { profissionalId: idDe('Ana Souza') }, calculo: { tipo: 'percentual', percentual: 40, abaterCusto: true }, vencimento: VENCE_DIA_5 } },
    { id: 'r2', nome: 'Consultas', dados: { limites: { categoriaId: idDe('Consultas') }, calculo: { tipo: 'fixo', valorCentavos: 5000 }, vencimento: VENCE_DIA_5 } },
  ];

  it.each([
    ['a regra citada, de 40% para 50%', 'r1', 'comissão da Ana', ['Muda a comissão da Ana de 40% para 50%'], null],
    ['a regra errada', 'r2', 'comissão da Ana', ['Muda a comissão da Ana para 50%'], 'id'],
    ['nenhuma citada', 'r1', 'comissão', ['Muda a comissão para 50%'], 'id'],
    ['pelo número da lista', 'r1', '1', ['Muda para 50%', 'Qual?', '1'], null],
  ])('alterar: %s', (_nome, id, trecho, falas, esperado) => {
    expect(
      perguntado({ acao: 'alterar', id, regras, dados: { percentual: 50 }, citacoes: { id: trecho, percentual: '50%' }, falas }),
    ).toBe(esperado);
  });

  it('alterar o vencimento: o dia de agora não conta (o JSONB devolve as chaves em outra ordem)', () => {
    const doBanco = [
      { ...regras[0], dados: { ...regras[0].dados, vencimento: { dia: 5, tipo: 'dia_do_mes_seguinte' } } },
    ];

    expect(
      perguntado({
        acao: 'alterar',
        id: 'r1',
        regras: doBanco,
        dados: { vencimento: { tipo: 'dia_do_mes_seguinte', dia: 10 } },
        citacoes: { id: 'comissão da Ana', vencimento: 'dia 10' },
        falas: ['Muda a comissão da Ana do dia 5 para o dia 10'],
      }),
    ).toBeNull();
  });

  it('cria: corpo pronto para /regras, nome sugerido e exemplo calculado', async () => {
    const proposta = await conferir(DA_ANA, 'A Ana recebe 40%, todo dia 5');

    expect(proposta).toMatchObject({
      dados: {
        tipo: COMISSAO.TIPO_DE_REGRA,
        nome: 'Comissão — Ana Souza',
        dados: {
          limites: { profissionalId: idDe('Ana Souza') },
          calculo: { tipo: 'percentual', percentual: 40 },
          vencimento: VENCE_DIA_5,
        },
      },
      sugeridos: ['nome'],
      previa: { exemplo: { comissaoCentavos: 40_000 }, antes: null },
      salvar: { metodo: 'POST', caminho: '/regras' },
    });

    expect(proposta.previa.texto).toContain('Ana Souza');
  });

  it('altera: só o que mudou, com o antes', async () => {
    const proposta = await conferir(
      { percentual: 50 },
      'Muda a comissão da Ana para 50%',
      { ...CONTEXTO, regras },
      { acao: 'alterar', id: 'r1' },
    );

    expect(proposta.dados).toEqual({
      dados: { ...regras[0].dados, calculo: { tipo: 'percentual', percentual: 50, abaterCusto: true } },
    });

    expect(proposta.salvar).toEqual({ metodo: 'PUT', caminho: '/regras/r1/rascunho' });
    expect(proposta.previa.antes.texto).toContain('40%');
  });

  it.each([
    ['o convênio citado ficou de fora', DA_ANA, 'A Ana recebe 40% no Saúde X, todo dia 5', /Saúde X/],
    ['o custo citado ficou de fora', DA_ANA, 'A Ana recebe 40% depois do custo do laboratório, todo dia 5', /custo/],
    ['a categoria citada no singular ficou de fora', { percentual: 10, vencimento: VENCE_DIA_5 }, '10% para todos por consulta, dia 5', /Consultas/],
    ['a taxa citada só como crédito e débito', DA_ANA, 'A Ana recebe 40%, desconta 3% no crédito e 1% no débito, dia 5', /taxa/],
    ['valor fixo somado ao percentual', DA_ANA, 'A Ana recebe 40% mais R$ 50, dia 5', /R\$/],
    ['a taxa da maquininha', DA_ANA, 'A Ana recebe 40% e a maquininha come 3%, dia 5\n40%', /taxa/],
    ['custo com valor fixo', { valorFixoCentavos: 5000, profissionalId: idDe('Ana Souza'), vencimento: VENCE_DIA_5 }, 'A Ana recebe R$ 50 descontando o custo, dia 5', /custo/],
    ['"todos os atendimentos" não apaga a Ana', { percentual: 40, vencimento: VENCE_DIA_5 }, 'A Ana recebe 40%, dia 5\nem todos os atendimentos', /Ana/],
    ['"não é para todos"', { percentual: 40, vencimento: VENCE_DIA_5 }, 'A Ana recebe 40%, dia 5\nnão vale para todos', /Ana/],
    ['a taxa citada ficou de fora', DA_ANA, 'A Ana recebe 40% tirando a taxa do cartão, todo dia 5', /taxa/],
  ])('%s: explica em vez de propor', async (_nome, dados, fala, mensagem) => {
    await expect(conferir(dados, fala)).rejects.toThrow(mensagem);
  });

  it('"15 dias" não é a Carla Dias, e a correção mais recente vale', async () => {
    const paraTodos = { percentual: 10, vencimento: { tipo: 'dias_depois', dias: 15 } };

    await expect(conferir(paraTodos, '10% para todos, 15 dias depois')).resolves.toBeDefined();

    await expect(
      conferir(paraTodos, 'A Ana recebe 10%, 15 dias depois\nna verdade, vale para todos'),
    ).resolves.toBeDefined();
  });

  it('alterar sem mudar nada (ex.: tirar um limite) explica que é pela tela', async () => {
    await expect(
      conferir({}, 'Tira o limite da regra da Ana', { ...CONTEXTO, regras }, { acao: 'alterar', id: 'r1' }),
    ).rejects.toThrow(/tela/);
  });

  const naRegra = (dados, fala, atual = regras[0]) =>
    conferir(dados, fala, { ...CONTEXTO, regras: [atual] }, { acao: 'alterar', id: 'r1' });

  it('alterar: a pessoa nova, ou o percentual novo, não some', async () => {
    await expect(naRegra({ percentual: 50 }, 'A regra da Ana passa para a Paula, 50%')).rejects.toThrow(/Paula/);

    await expect(
      naRegra({ percentual: 40, abaterCusto: false }, 'Muda a da Ana para 50% sem descontar o custo'),
    ).rejects.toThrow(/50/);
  });

  it('alterar: o valor que o modelo repete sem mudar não vira pergunta', () => {
    const calculo = { tipo: 'percentual', percentual: 40, taxaCartao: { credito: 3, debito: 2 } };

    expect(
      perguntado({
        acao: 'alterar',
        id: 'r1',
        regras: [{ ...regras[0], dados: { ...regras[0].dados, calculo } }],
        dados: { percentual: 40, taxaCredito: 3, taxaDebito: 1, vencimento: VENCE_DIA_5 },
        citacoes: { id: 'da Ana', taxaDebito: '1% no débito' },
        falas: ['Na comissão da Ana, a taxa passa para 1% no débito'],
      }),
    ).toBeNull();
  });

  it('a saída que o aviso da categoria ensina funciona', async () => {
    await expect(
      conferir(DA_ANA, 'A Ana recebe 40% por consulta, dia 5\nvale para todas as categorias'),
    ).resolves.toBeDefined();
  });

  it('leitura: negação, dias úteis, mudança relativa e nomes', () => {
    expect(custoDito('sem taxa e com custo')).toBe(true);
    expect(custoDito('40% sem juros descontando o custo')).toBe(true);
    expect(custoDito('nao estou descontando o custo')).toBe(false);
    expect(paraTodosDito('descontando todo o custo')).toBe(false);
    expect(paraTodosDito('todos recebem no dia 5')).toBe(true);
    expect(vencimentosDitos('10 dias uteis')).not.toContainEqual({ tipo: 'dias_depois', dias: 10 });
    expect(vencimentosDitos('dia 5 deste mes')).not.toContainEqual(VENCE_DIA_5);
    expect(percentuaisDitos('aumenta 5%').comissao).toEqual([]);
    expect(percentuaisDitos('aumenta a comissao de 40% para 50%').comissao).toEqual([50]);

    expect(percentuaisDitos('3% credito, 2% debito. comissao de 40%')).toMatchObject({
      comissao: [40],
      credito: [3],
      debito: [2],
    });

    expect(percentuaisDitos('3% no credito e no debito. comissao de 40%').comissao).toEqual([40]);

    const nomes = (achadas) => achadas.map(({ nome }) => nome);

    expect(nomes(opcoesDitas('implantodontia', lista('Implante', 'Implantodontia'), ({ nome }) => nome))).toEqual(['Implantodontia']);
    expect(nomes(pessoasDitas('joao e pedro', lista('João Pedro', 'Pedro', 'João Silva'))).length).toBeGreaterThan(1);
  });

  it('já há regra com os mesmos limites: manda alterar a que existe', async () => {
    await expect(
      conferir(DA_ANA, 'A Ana recebe 40%, todo dia 5', { ...CONTEXTO, regras }),
    ).rejects.toThrow(/Comissão da Ana/);
  });
});
