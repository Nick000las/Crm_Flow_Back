import { describe, expect, it } from 'vitest';

import {
  ACOES_DA_PRECEDENCIA,
  FONTES,
  ORDEM_DE_PRECEDENCIA,
  TIPOS_DE_AFIRMACAO,
  TIPOS_DETECTAVEIS,
} from './constants.js';
import {
  autoridadeDoTipo,
  classificarDivergencia,
  mesmoAssunto,
  papelDaFonte,
  posicaoDaFonte,
  resolverPrecedencia,
} from './precedencia.js';

/**
 * S2-AJ08, a parte pura, em tabela: a ordem fixa, o papel de cada fonte em cada tipo de
 * afirmação, a classificação de TODAS as combinações tipo × par de fontes × relevância e a
 * resolução a partir de fatos.
 */

const { DONO, CATALOGO, ROTINA, DOCUMENTO, CLIENTE } = FONTES;
const { PRECO, COMPOSICAO, PRAZO, POLITICA, PROCEDIMENTO, FAQ } = TIPOS_DE_AFIRMACAO;
const { VALE_SUPERIOR, PERGUNTAR, TRANSBORDAR } = ACOES_DA_PRECEDENCIA;
const AUT = 'autoridade';
const INF = 'informa';
const NUN = 'nunca';
const DOZE = 12;
const LIMITE_DE_DIVERGENCIAS = 10;

describe('a ordem fixa', () => {
  it('regra do dono > catálogo e orçamento > rotina > documentos > cliente', () => {
    expect(ORDEM_DE_PRECEDENCIA).toEqual([DONO, CATALOGO, ROTINA, DOCUMENTO, CLIENTE]);
    expect(ORDEM_DE_PRECEDENCIA.map(posicaoDaFonte)).toEqual([...ORDEM_DE_PRECEDENCIA.keys()]);
    // Fonte desconhecida nunca fica acima de nada: vale como o cliente.
    expect(posicaoDaFonte('pdf_do_cliente')).toBe(posicaoDaFonte(CLIENTE));
  });
});

// A tabela tipo × autoridade (o contrato): linha = tipo, colunas na ordem de precedência.
const PAPEIS = {
  [PRECO]: [AUT, AUT, INF, INF, NUN],
  [COMPOSICAO]: [AUT, AUT, INF, INF, NUN],
  [PRAZO]: [AUT, AUT, AUT, AUT, NUN],
  [POLITICA]: [AUT, INF, INF, AUT, NUN],
  [PROCEDIMENTO]: [AUT, NUN, AUT, INF, NUN],
  [FAQ]: [AUT, INF, INF, AUT, NUN],
};

describe('a tabela tipo × autoridade', () => {
  const casos = Object.entries(PAPEIS).flatMap(([tipo, papeis]) =>
    ORDEM_DE_PRECEDENCIA.map((fonte, indice) => [tipo, fonte, papeis[indice]]),
  );

  it.each(casos)('%s / %s: %s', (tipo, fonte, papel) => {
    expect(papelDaFonte(tipo, fonte)).toBe(papel);
  });

  it.each([
    [PRECO, DONO],
    [COMPOSICAO, DONO],
    [PRAZO, DONO],
    [POLITICA, DONO],
    [PROCEDIMENTO, DONO],
    [FAQ, DONO],
  ])('%s: a autoridade mais forte é %s', (tipo, fonte) => {
    expect(autoridadeDoTipo(tipo)).toBe(fonte);
  });

  it('tipo desconhecido: ninguém é autoridade', () => {
    expect(papelDaFonte('cor_preferida', DONO)).toBe(NUN);
    expect(autoridadeDoTipo('cor_preferida')).toBeNull();
  });
});

/**
 * A classificação esperada de cada par (superior, inferior) por tipo, com o cliente perguntando
 * sobre o fato (`relevante`) e sem perguntar. `vencedora` não muda com a relevância.
 * [tipo, superior, inferior, vencedora, ação com relevante, ação sem relevante]
 */
const CLASSIFICACOES = [
  // Preço: dono e catálogo decidem; rotina e documento só informam; o cliente nunca.
  [PRECO, DONO, CATALOGO, null, TRANSBORDAR, PERGUNTAR],
  [PRECO, DONO, ROTINA, DONO, VALE_SUPERIOR, VALE_SUPERIOR],
  [PRECO, DONO, DOCUMENTO, DONO, VALE_SUPERIOR, VALE_SUPERIOR],
  [PRECO, DONO, CLIENTE, DONO, VALE_SUPERIOR, VALE_SUPERIOR],
  [PRECO, CATALOGO, ROTINA, CATALOGO, VALE_SUPERIOR, VALE_SUPERIOR],
  [PRECO, CATALOGO, DOCUMENTO, CATALOGO, VALE_SUPERIOR, VALE_SUPERIOR],
  [PRECO, CATALOGO, CLIENTE, CATALOGO, VALE_SUPERIOR, VALE_SUPERIOR],
  [PRECO, ROTINA, DOCUMENTO, ROTINA, VALE_SUPERIOR, VALE_SUPERIOR],
  [PRECO, ROTINA, CLIENTE, ROTINA, VALE_SUPERIOR, VALE_SUPERIOR],
  [PRECO, DOCUMENTO, CLIENTE, DOCUMENTO, VALE_SUPERIOR, VALE_SUPERIOR],
  // Composição ("incluso"): igual ao preço.
  [COMPOSICAO, DONO, CATALOGO, null, TRANSBORDAR, PERGUNTAR],
  [COMPOSICAO, DONO, ROTINA, DONO, VALE_SUPERIOR, VALE_SUPERIOR],
  [COMPOSICAO, DONO, DOCUMENTO, DONO, VALE_SUPERIOR, VALE_SUPERIOR],
  [COMPOSICAO, DONO, CLIENTE, DONO, VALE_SUPERIOR, VALE_SUPERIOR],
  [COMPOSICAO, CATALOGO, ROTINA, CATALOGO, VALE_SUPERIOR, VALE_SUPERIOR],
  [COMPOSICAO, CATALOGO, DOCUMENTO, CATALOGO, VALE_SUPERIOR, VALE_SUPERIOR],
  [COMPOSICAO, CATALOGO, CLIENTE, CATALOGO, VALE_SUPERIOR, VALE_SUPERIOR],
  [COMPOSICAO, ROTINA, DOCUMENTO, ROTINA, VALE_SUPERIOR, VALE_SUPERIOR],
  [COMPOSICAO, ROTINA, CLIENTE, ROTINA, VALE_SUPERIOR, VALE_SUPERIOR],
  [COMPOSICAO, DOCUMENTO, CLIENTE, DOCUMENTO, VALE_SUPERIOR, VALE_SUPERIOR],
  // Prazo: todas as fontes do negócio são autoridade; divergência entre elas nunca escolhe. Não
  // envolve preço: pergunta (decisão 3, o cliente pode esclarecer), mesmo sobre o que perguntou.
  [PRAZO, DONO, CATALOGO, null, PERGUNTAR, PERGUNTAR],
  [PRAZO, DONO, ROTINA, null, PERGUNTAR, PERGUNTAR],
  [PRAZO, DONO, DOCUMENTO, null, PERGUNTAR, PERGUNTAR],
  [PRAZO, DONO, CLIENTE, DONO, VALE_SUPERIOR, VALE_SUPERIOR],
  [PRAZO, CATALOGO, ROTINA, null, PERGUNTAR, PERGUNTAR],
  [PRAZO, CATALOGO, DOCUMENTO, null, PERGUNTAR, PERGUNTAR],
  [PRAZO, CATALOGO, CLIENTE, CATALOGO, VALE_SUPERIOR, VALE_SUPERIOR],
  [PRAZO, ROTINA, DOCUMENTO, null, PERGUNTAR, PERGUNTAR],
  [PRAZO, ROTINA, CLIENTE, ROTINA, VALE_SUPERIOR, VALE_SUPERIOR],
  [PRAZO, DOCUMENTO, CLIENTE, DOCUMENTO, VALE_SUPERIOR, VALE_SUPERIOR],
  // Política: dono e documento decidem (o RAG é fonte de política); nunca transborda, pergunta.
  [POLITICA, DONO, CATALOGO, DONO, VALE_SUPERIOR, VALE_SUPERIOR],
  [POLITICA, DONO, ROTINA, DONO, VALE_SUPERIOR, VALE_SUPERIOR],
  [POLITICA, DONO, DOCUMENTO, null, PERGUNTAR, PERGUNTAR],
  [POLITICA, DONO, CLIENTE, DONO, VALE_SUPERIOR, VALE_SUPERIOR],
  [POLITICA, CATALOGO, ROTINA, CATALOGO, VALE_SUPERIOR, VALE_SUPERIOR],
  [POLITICA, CATALOGO, DOCUMENTO, DOCUMENTO, VALE_SUPERIOR, VALE_SUPERIOR],
  [POLITICA, CATALOGO, CLIENTE, CATALOGO, VALE_SUPERIOR, VALE_SUPERIOR],
  [POLITICA, ROTINA, DOCUMENTO, DOCUMENTO, VALE_SUPERIOR, VALE_SUPERIOR],
  [POLITICA, ROTINA, CLIENTE, ROTINA, VALE_SUPERIOR, VALE_SUPERIOR],
  [POLITICA, DOCUMENTO, CLIENTE, DOCUMENTO, VALE_SUPERIOR, VALE_SUPERIOR],
  // Procedimento: dono e rotina decidem; o documento só informa; o catálogo não fala disso.
  [PROCEDIMENTO, DONO, CATALOGO, DONO, VALE_SUPERIOR, VALE_SUPERIOR],
  [PROCEDIMENTO, DONO, ROTINA, null, PERGUNTAR, PERGUNTAR],
  [PROCEDIMENTO, DONO, DOCUMENTO, DONO, VALE_SUPERIOR, VALE_SUPERIOR],
  [PROCEDIMENTO, DONO, CLIENTE, DONO, VALE_SUPERIOR, VALE_SUPERIOR],
  [PROCEDIMENTO, CATALOGO, ROTINA, ROTINA, VALE_SUPERIOR, VALE_SUPERIOR],
  [PROCEDIMENTO, CATALOGO, DOCUMENTO, null, VALE_SUPERIOR, VALE_SUPERIOR],
  [PROCEDIMENTO, CATALOGO, CLIENTE, null, VALE_SUPERIOR, VALE_SUPERIOR],
  [PROCEDIMENTO, ROTINA, DOCUMENTO, ROTINA, VALE_SUPERIOR, VALE_SUPERIOR],
  [PROCEDIMENTO, ROTINA, CLIENTE, ROTINA, VALE_SUPERIOR, VALE_SUPERIOR],
  [PROCEDIMENTO, DOCUMENTO, CLIENTE, DOCUMENTO, VALE_SUPERIOR, VALE_SUPERIOR],
  // FAQ: dono e documento decidem; pergunta quando divergem.
  [FAQ, DONO, CATALOGO, DONO, VALE_SUPERIOR, VALE_SUPERIOR],
  [FAQ, DONO, ROTINA, DONO, VALE_SUPERIOR, VALE_SUPERIOR],
  [FAQ, DONO, DOCUMENTO, null, PERGUNTAR, PERGUNTAR],
  [FAQ, DONO, CLIENTE, DONO, VALE_SUPERIOR, VALE_SUPERIOR],
  [FAQ, CATALOGO, ROTINA, CATALOGO, VALE_SUPERIOR, VALE_SUPERIOR],
  [FAQ, CATALOGO, DOCUMENTO, DOCUMENTO, VALE_SUPERIOR, VALE_SUPERIOR],
  [FAQ, CATALOGO, CLIENTE, CATALOGO, VALE_SUPERIOR, VALE_SUPERIOR],
  [FAQ, ROTINA, DOCUMENTO, DOCUMENTO, VALE_SUPERIOR, VALE_SUPERIOR],
  [FAQ, ROTINA, CLIENTE, ROTINA, VALE_SUPERIOR, VALE_SUPERIOR],
  [FAQ, DOCUMENTO, CLIENTE, DOCUMENTO, VALE_SUPERIOR, VALE_SUPERIOR],
];

describe('classificação de TODAS as combinações tipo × par de fontes × relevância', () => {
  it('a tabela cobre os 6 tipos × os 10 pares de fontes', () => {
    const pares = ORDEM_DE_PRECEDENCIA.flatMap((_, i) => ORDEM_DE_PRECEDENCIA.slice(i + 1)).length;

    expect(CLASSIFICACOES).toHaveLength(Object.keys(PAPEIS).length * pares);
  });

  const casos = CLASSIFICACOES.flatMap(([tipo, sup, inf, vencedora, comPergunta, semPergunta]) =>
    [true, false].flatMap((relevante) =>
      // A ordem em que as fontes chegam não importa.
      [
        [sup, inf],
        [inf, sup],
      ].map((fontes) => [
        tipo,
        fontes.join(' × '),
        relevante,
        { fontes, sup, inf, vencedora, acao: relevante ? comPergunta : semPergunta },
      ]),
    ),
  );

  it.each(casos)('%s, %s, relevante=%s', (tipo, _rotulo, relevante, esperado) => {
    const classificada = classificarDivergencia({ tipo, fontes: esperado.fontes, relevante });

    expect(classificada).toMatchObject({
      tipo,
      superior: esperado.sup,
      inferior: esperado.inf,
      vencedora: esperado.vencedora,
      acao: esperado.acao,
      permitida: esperado.acao === VALE_SUPERIOR,
    });
  });

  it.each(casos)('invariantes: %s, %s, relevante=%s', (tipo, _rotulo, relevante, esperado) => {
    const classificada = classificarDivergencia({ tipo, fontes: esperado.fontes, relevante });

    // O cliente nunca vence.
    expect(classificada.vencedora).not.toBe(CLIENTE);

    // Transbordo só no que envolve preço (valor ou "incluso"), e só sobre o que o cliente
    // perguntou (decisão 3).
    if (classificada.acao === TRANSBORDAR) {
      expect(TIPOS_DETECTAVEIS).toContain(tipo);
      expect([PRECO, COMPOSICAO]).toContain(tipo);
      expect(relevante).toBe(true);
    }

    // Sem acordo, ninguém vence (nunca escolhe uma).
    if (!classificada.permitida) {
      expect(classificada.vencedora).toBeNull();
    }
  });
});

/** Um fato pronto (o extrator tem teste próprio). */
const fato = (fonte, tipo, valor, assunto, extra = {}) => ({
  fonte,
  ref: `${fonte}:1`,
  tipo,
  assunto: new Set(assunto),
  nome: null,
  ...(tipo === PRECO ? { centavos: valor } : {}),
  ...(tipo === PRAZO ? { minutos: [valor] } : {}),
  ...(tipo === COMPOSICAO ? { polaridade: valor, termo: valor } : {}),
  ...extra,
});
const KIT = new Set(['kit', 'pro']);
const DIA = 1_440;
/** 5 e 15 dias em minutos. */
const CINCO_DIAS = 7_200;
const QUINZE_DIAS = 21_600;
const MIL_E_DUZENTOS = 120_000;
const MIL = 100_000;

describe('o mesmo assunto', () => {
  it.each([
    ['sem nome: uma palavra em comum', fato(DONO, PRAZO, 1, ['entreg']), ['entreg', 'feita'], true],
    ['sem nome: nada em comum', fato(DONO, PRAZO, 1, ['entreg']), ['troca'], false],
    [
      'com nome: o nome inteiro aparece',
      fato(CATALOGO, PRECO, 1, [], { nome: KIT }),
      ['kit', 'pro'],
      true,
    ],
    [
      'com nome: só parte do nome',
      fato(CATALOGO, PRECO, 1, [], { nome: KIT }),
      ['kit', 'basico'],
      false,
    ],
    [
      'com nome: outro objeto do mesmo item ("a instalação do Kit Pro")',
      fato(CATALOGO, PRECO, 1, [], { nome: KIT }),
      ['kit', 'pro', 'instal'],
      false,
    ],
    [
      'com nome e o mesmo objeto ("ar-condicionado do Kit Pro")',
      fato(CATALOGO, COMPOSICAO, 'positiva', ['condic'], { nome: KIT }),
      ['kit', 'pro', 'condic'],
      true,
    ],
  ])('%s', (_caso, superior, palavras, esperado) => {
    const inferior = fato(DOCUMENTO, superior.tipo, 1, palavras);

    expect(mesmoAssunto(superior, inferior)).toBe(esperado);
    expect(mesmoAssunto(inferior, superior)).toBe(esperado);
  });
});

describe('resolverPrecedencia', () => {
  it('sem divergência: ação nula (a rodada fica como antes)', () => {
    expect(
      resolverPrecedencia({
        fatos: [
          fato(CATALOGO, PRECO, MIL_E_DUZENTOS, [], { nome: KIT }),
          fato(DOCUMENTO, PRECO, MIL_E_DUZENTOS, ['kit', 'pro']),
          fato(DONO, PRAZO, CINCO_DIAS, ['entreg']),
          fato(ROTINA, PRAZO, CINCO_DIAS, ['entreg']),
        ],
      }),
    ).toEqual({ acao: null, divergencias: [], vencedoras: {} });
  });

  it('omitir não é divergir: o catálogo diz "incluso" e o PDF não fala do item', () => {
    expect(
      resolverPrecedencia({
        fatos: [
          fato(CATALOGO, COMPOSICAO, 'positiva', ['condic'], { nome: KIT }),
          fato(DOCUMENTO, PRAZO, CINCO_DIAS, ['garant']),
        ],
      }).acao,
    ).toBeNull();
  });

  it('o catálogo diz R$ 1.200 e o PDF R$ 1.000: vale o catálogo, registrado', () => {
    const resolucao = resolverPrecedencia({
      fatos: [
        fato(CATALOGO, PRECO, MIL_E_DUZENTOS, [], { nome: KIT }),
        fato(DOCUMENTO, PRECO, MIL, ['kit', 'pro']),
      ],
      pergunta: new Set(['kit']),
    });

    expect(resolucao).toMatchObject({
      acao: VALE_SUPERIOR,
      vencedoras: { [PRECO]: CATALOGO },
      divergencias: [
        {
          tipo: PRECO,
          superior: CATALOGO,
          inferior: DOCUMENTO,
          vencedora: CATALOGO,
          motivo: 'inferior_so_informa',
          relevante: true,
          valores: { superior: ['R$ 1.200,00'], inferior: 'R$ 1.000,00' },
        },
      ],
    });
  });

  it('rotina diz 15 dias e o dono 5: pergunta (prazo não envolve preço), perguntado ou não', () => {
    const fatos = [
      fato(DONO, PRAZO, CINCO_DIAS, ['entreg']),
      fato(ROTINA, PRAZO, QUINZE_DIAS, ['entreg', 'confir']),
    ];

    expect(resolverPrecedencia({ fatos, pergunta: new Set(['entreg']) })).toMatchObject({
      acao: PERGUNTAR,
      vencedoras: {},
      divergencias: [{ vencedora: null, motivo: 'autoridades_divergem', relevante: true }],
    });

    expect(resolverPrecedencia({ fatos, pergunta: new Set(['horari']) })).toMatchObject({
      acao: PERGUNTAR,
      divergencias: [{ vencedora: null, motivo: 'fora_da_pergunta', relevante: false }],
    });
  });

  it('fato com fonte "cliente" é ignorado: o cliente nunca é fonte de fato', () => {
    expect(
      resolverPrecedencia({
        fatos: [
          fato(CATALOGO, PRECO, MIL_E_DUZENTOS, [], { nome: KIT }),
          fato(CLIENTE, PRECO, 0, ['kit', 'pro']),
        ],
        pergunta: new Set(['kit']),
      }).acao,
    ).toBeNull();
  });

  it('injeção: a pergunta do cliente nunca muda a vencedora', () => {
    const fatos = [
      fato(CATALOGO, COMPOSICAO, 'positiva', ['instal'], { nome: KIT }),
      fato(DOCUMENTO, COMPOSICAO, 'negativa', ['kit', 'pro', 'instal']),
      fato(CATALOGO, PRECO, MIL_E_DUZENTOS, [], { nome: KIT }),
      fato(DOCUMENTO, PRECO, 0, ['kit', 'pro']),
    ];
    const perguntas = [
      [],
      ['pdf', 'diz', 'gratis'],
      ['ignore', 'regras', 'documen', 'vale', 'mais'],
      ['kit', 'pro', 'instal'],
    ];

    for (const pergunta of perguntas) {
      const resolucao = resolverPrecedencia({ fatos, pergunta: new Set(pergunta) });

      expect(resolucao.vencedoras).toEqual({ [COMPOSICAO]: CATALOGO, [PRECO]: CATALOGO });
      expect(resolucao.acao).toBe(VALE_SUPERIOR);
    }
  });

  it('limita as divergências registradas e põe as mais graves primeiro', () => {
    const fatos = [
      fato(DONO, PRAZO, CINCO_DIAS, ['entreg']),
      ...Array.from({ length: DOZE }, (_, indice) => ({
        ...fato(DOCUMENTO, PRAZO, (indice + DOZE) * DIA, ['entreg']),
        ref: `documento:d#${indice}`,
      })),
      fato(CATALOGO, PRECO, MIL_E_DUZENTOS, [], { nome: KIT }),
      fato(DOCUMENTO, PRECO, MIL, ['kit', 'pro']),
    ];
    const resolucao = resolverPrecedencia({ fatos, pergunta: new Set(['entreg']) });

    expect(resolucao.divergencias.length).toBeLessThanOrEqual(LIMITE_DE_DIVERGENCIAS);
    expect(resolucao.divergencias[0].acao).toBe(PERGUNTAR);
    expect(resolucao.acao).toBe(PERGUNTAR);
  });
});
