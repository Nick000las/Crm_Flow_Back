import { describe, expect, it } from 'vitest';

import { blocoDasRotinas } from '#modules/nucleo/atendimento/rotinas/prompt.js';

import { LIMITES_DOS_GATILHOS } from './constants.js';
import {
  CONFIGURACAO_DOS_GATILHOS,
  entradaNaEtapa,
  errosDosGatilhos,
  gatilhosQueValem,
  gatilhosSchema,
  itensDoValor,
  rotinaPreferida,
  termoDaEtapa,
  visaoDosGatilhos,
} from './gatilhos.js';

const FUNIL = '11111111-1111-4111-8111-111111111111';
const OUTRO_FUNIL = '22222222-2222-4222-8222-222222222222';
const ROTINA = '33333333-3333-4333-8333-333333333333';
const ROTINA_INATIVA = '44444444-4444-4444-8444-444444444444';
const NEGOCIO = '55555555-5555-4555-8555-555555555555';
const PESSOA = '66666666-6666-4666-8666-666666666666';
const DONA = '77777777-7777-4777-8777-777777777777';
/** Itens que apontam para etapa ou funil que não existe mais (no exemplo abaixo). */
const IGNORADOS = 2;
const NOME_LONGO = 80;

const existentes = {
  funis: [
    {
      id: FUNIL,
      nome: 'Vendas',
      tipo: 'sales',
      etapas: [
        { chave: 'novo', nome: 'Novo', categoria: 'aberto' },
        { chave: 'negociacao', nome: 'Negociação', categoria: 'aberto' },
        { chave: 'ganho', nome: 'Ganho', categoria: 'ganho' },
      ],
    },
  ],
  rotinas: [{ id: ROTINA, titulo: 'Fechar proposta' }],
};

const evento = (tipo, chaves) => ({
  tipo,
  entidade: { tipo: 'deal', id: NEGOCIO },
  chaves: { leadId: PESSOA, pipelineId: FUNIL, ...chaves },
});

describe('esquema da chave (C15 v0)', () => {
  it('o padrão de fábrica passa no esquema e não marca nada', () => {
    const padrao = CONFIGURACAO_DOS_GATILHOS.padroes.generico;

    expect(gatilhosSchema.parse(padrao)).toEqual({ etapas: [] });
    expect(CONFIGURACAO_DOS_GATILHOS.id).toBe('atendimento.funil.gatilhos_de_etapa');
  });

  it('descarta o item sem efeito e recusa etapa repetida, chave estranha e rotina que não é uuid', () => {
    expect(
      gatilhosSchema.parse({
        etapas: [
          { pipelineId: FUNIL, etapa: 'novo', pararBot: false, rotinaId: null },
          { pipelineId: FUNIL, etapa: 'negociacao', pararBot: true },
        ],
      }).etapas,
    ).toEqual([{ pipelineId: FUNIL, etapa: 'negociacao', pararBot: true, rotinaId: null }]);

    const repetida = { pipelineId: FUNIL, etapa: 'novo', pararBot: true, rotinaId: null };

    expect(gatilhosSchema.safeParse({ etapas: [repetida, repetida] }).success).toBe(false);

    expect(gatilhosSchema.safeParse({ etapas: [{ ...repetida, extra: 1 }] }).success).toBe(false);

    expect(gatilhosSchema.safeParse({ etapas: [{ ...repetida, rotinaId: 'R1' }] }).success).toBe(
      false,
    );
  });

  it('valor fora do esquema (gravado à mão) vale como nenhum gatilho', () => {
    expect(itensDoValor({ etapas: 'tudo' })).toEqual([]);
    expect(itensDoValor(null)).toEqual([]);
  });
});

describe('o que vale e a tela', () => {
  const itens = [
    { pipelineId: FUNIL, etapa: 'negociacao', pararBot: true, rotinaId: ROTINA },
    { pipelineId: FUNIL, etapa: 'ganho', pararBot: true, rotinaId: ROTINA_INATIVA },
    { pipelineId: FUNIL, etapa: 'apagada', pararBot: true, rotinaId: null },
    { pipelineId: OUTRO_FUNIL, etapa: 'novo', pararBot: true, rotinaId: null },
  ];

  it('etapa que sumiu é ignorada; rotina inativa ou de outro tenant vira "sem rotina"', () => {
    const { validos, ignorados } = gatilhosQueValem(itens, existentes);

    expect(ignorados).toBe(IGNORADOS);

    expect(validos.get(`${FUNIL}:negociacao`)).toMatchObject({
      rotinaId: ROTINA,
      nome: 'Negociação',
    });

    expect(validos.get(`${FUNIL}:ganho`)).toMatchObject({
      pararBot: true,
      rotinaId: null,
      rotinaIndisponivel: true,
    });
  });

  it('a tela lista todas as etapas ativas, com o que está marcado e o aviso da rotina', () => {
    const visao = visaoDosGatilhos(itens, existentes);

    expect(visao.ignorados).toBe(IGNORADOS);
    expect(visao.rotinas).toEqual([{ id: ROTINA, titulo: 'Fechar proposta' }]);

    expect(visao.funis[0].etapas).toEqual([
      {
        chave: 'novo',
        nome: 'Novo',
        categoria: 'aberto',
        pararBot: false,
        rotinaId: null,
        rotinaIndisponivel: false,
      },
      {
        chave: 'negociacao',
        nome: 'Negociação',
        categoria: 'aberto',
        pararBot: true,
        rotinaId: ROTINA,
        rotinaIndisponivel: false,
      },
      {
        chave: 'ganho',
        nome: 'Ganho',
        categoria: 'ganho',
        pararBot: true,
        rotinaId: null,
        rotinaIndisponivel: true,
      },
    ]);
  });

  it('o PUT aponta a etapa, o funil e a rotina inválidos pelo índice do corpo', () => {
    expect(
      errosDosGatilhos(
        [
          { pipelineId: FUNIL, etapa: 'negociacao', pararBot: true, rotinaId: ROTINA },
          { pipelineId: FUNIL, etapa: 'apagada', pararBot: true, rotinaId: null },
          { pipelineId: OUTRO_FUNIL, etapa: 'novo', pararBot: true, rotinaId: null },
          { pipelineId: FUNIL, etapa: 'novo', pararBot: false, rotinaId: ROTINA_INATIVA },
          { pipelineId: OUTRO_FUNIL, etapa: 'x', pararBot: false, rotinaId: null },
        ],
        existentes,
      ),
    ).toEqual({
      'etapas.1.etapa': [expect.stringContaining('não existe mais')],
      'etapas.2.pipelineId': [expect.stringContaining('funil')],
      'etapas.3.rotinaId': [expect.stringContaining('rotina ativa')],
    });
  });
});

describe('entrada na etapa pelo evento do C1', () => {
  it('mudou de etapa, ganhou, perdeu, reabriu ou trocou de funil: entrou, com o autor', () => {
    for (const tipo of ['deal.status_changed', 'deal.won', 'deal.lost', 'deal.reopened']) {
      expect(
        entradaNaEtapa(
          evento(tipo, { status: 'negociacao', statusAnterior: 'novo', autorId: DONA }),
        ),
      ).toEqual({
        oportunidadeId: NEGOCIO,
        pessoaId: PESSOA,
        pipelineId: FUNIL,
        etapa: 'negociacao',
        autorId: DONA,
      });
    }

    expect(
      entradaNaEtapa(
        evento('deal.pipeline_changed', {
          status: 'novo',
          statusAnterior: 'novo',
          pipelineAnteriorId: OUTRO_FUNIL,
        }),
      ),
    ).toMatchObject({ etapa: 'novo', autorId: null });
  });

  it('criado já na etapa conta como entrada', () => {
    expect(entradaNaEtapa(evento('deal.created', { status: 'negociacao' }))).toMatchObject({
      etapa: 'negociacao',
    });
  });

  it('mesma etapa, outra entidade ou sem ids: não é entrada', () => {
    expect(
      entradaNaEtapa(evento('deal.status_changed', { status: 'novo', statusAnterior: 'novo' })),
    ).toBeNull();

    expect(entradaNaEtapa(evento('deal.updated', { status: 'novo' }))).toBeNull();

    expect(
      entradaNaEtapa({
        tipo: 'deal.created',
        entidade: { tipo: 'pessoa', id: PESSOA },
        chaves: { status: 'novo' },
      }),
    ).toBeNull();

    expect(entradaNaEtapa(evento('deal.created', { status: '' }))).toBeNull();
  });
});

describe('rotina preferida', () => {
  const validos = gatilhosQueValem(
    [
      { pipelineId: FUNIL, etapa: 'negociacao', pararBot: false, rotinaId: ROTINA },
      { pipelineId: FUNIL, etapa: 'novo', pararBot: false, rotinaId: null },
    ],
    {
      ...existentes,
      rotinas: [...existentes.rotinas, { id: ROTINA_INATIVA, titulo: 'Outra' }],
    },
  ).validos;

  it('a da etapa do negócio aberto; sem negócio ou etapa sem rotina, nenhuma', () => {
    expect(rotinaPreferida([{ pipelineId: FUNIL, etapa: 'negociacao' }], validos)).toBe(ROTINA);
    expect(rotinaPreferida([{ pipelineId: FUNIL, etapa: 'novo' }], validos)).toBeNull();
    expect(rotinaPreferida([], validos)).toBeNull();
  });

  it('dois negócios com rotinas diferentes: nenhuma (o código não escolhe)', () => {
    const duas = new Map(validos);

    duas.set(`${OUTRO_FUNIL}:novo`, { rotinaId: ROTINA_INATIVA });

    expect(
      rotinaPreferida(
        [
          { pipelineId: FUNIL, etapa: 'negociacao' },
          { pipelineId: OUTRO_FUNIL, etapa: 'novo' },
        ],
        duas,
      ),
    ).toBeNull();
  });

  it('no prompt: sugestão só com o código, só sem rotina em andamento', () => {
    const rotinas = [
      {
        id: ROTINA,
        codigo: 'R1',
        titulo: 'Fechar proposta',
        quandoUsar: 'quando o cliente pedir proposta',
        passos: 'Confirme os itens e mande a proposta.',
        quandoTermina: null,
        aoTerminar: 'voltar_ao_fluxo',
        ferramentas: [],
        versao: 1,
        preferidaNaEtapa: true,
      },
    ];
    const sem = blocoDasRotinas({ rotinas, carregada: null, ferramentas: [] });

    expect(sem).toContain('Sugestão do dono para a etapa em que está o negócio deste cliente: R1.');
    expect(sem).toContain('a decisão continua sua');

    const comAndamento = blocoDasRotinas({ rotinas, carregada: rotinas[0], ferramentas: [] });

    expect(comAndamento).not.toContain('Sugestão do dono');

    const semPreferida = blocoDasRotinas({
      rotinas: [{ ...rotinas[0], preferidaNaEtapa: false }],
      carregada: null,
      ferramentas: [],
    });

    expect(semPreferida).not.toContain('Sugestão do dono');
  });
});

describe('termo do transbordo', () => {
  it('nome da etapa em uma linha, até 60', () => {
    expect(termoDaEtapa('  Negociação \n final ')).toBe('Negociação final');
    expect(termoDaEtapa('x'.repeat(NOME_LONGO))).toHaveLength(LIMITES_DOS_GATILHOS.TERMO);
    expect(termoDaEtapa('')).toBeNull();
  });
});
