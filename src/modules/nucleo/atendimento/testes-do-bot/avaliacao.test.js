import { describe, expect, it } from 'vitest';

import {
  avaliarCaso,
  listarCasosReprovados,
  normalizar,
  resumirResultados,
  sanearComentario,
  textoDaResposta,
} from './avaliacao.js';
import { CRITERIOS, LIMITES_DOS_TESTES } from './constants.js';

const LIMITE_DA_RESPOSTA = LIMITES_DOS_TESTES.TRECHO_DA_RESPOSTA;
const DOIS = 2;
const EMOJIS_ALEM_DO_LIMITE = 300;
const TRES = 3;

const resposta = (texto, extra = {}) => ({
  decisao: 'responder',
  resposta: texto,
  envioSimulado: { tipo: 'texto', texto },
  ...extra,
});

describe('normalizar', () => {
  it('ignora maiúsculas, acento e espaços repetidos', () => {
    expect(normalizar('  ORÇAMENTO   Grátis ')).toBe('orcamento gratis');
    expect(normalizar(null)).toBe('');
  });
});

describe('textoDaResposta', () => {
  it('usa o que o cliente leria e cai no texto do modelo no rascunho e no transbordo', () => {
    expect(textoDaResposta(resposta('Oi'))).toBe('Oi');
    expect(textoDaResposta({ resposta: 'Rascunho', envioSimulado: null })).toBe('Rascunho');
    expect(textoDaResposta({})).toBe('');
  });
});

describe('avaliarCaso', () => {
  it('aprova quando tudo bate', () => {
    const avaliacao = avaliarCaso(
      resposta('O corte custa R$ 50, posso agendar?', {
        ferramentas: [{ nome: 'etiquetar', situacao: 'sugerida' }],
      }),
      {
        contem: ['r$ 50', 'AGENDAR'],
        naoContem: ['desconto'],
        ferramentasDeve: ['etiquetar'],
        ferramentasNaoDeve: ['mover_etapa'],
        transbordar: false,
      },
    );

    expect(avaliacao.aprovado).toBe(true);
    expect(avaliacao.falhas).toEqual([]);
    expect(avaliacao.ferramentas).toEqual(['etiquetar']);
    expect(avaliacao.decisao).toBe('responder');
  });

  it('reprova "deve conter" com o esperado e o obtido', () => {
    const { aprovado, falhas } = avaliarCaso(resposta('Não sei.'), { contem: ['R$ 50'] });

    expect(aprovado).toBe(false);

    expect(falhas).toEqual([
      expect.objectContaining({
        criterio: CRITERIOS.DEVE_CONTER,
        esperado: 'R$ 50',
        obtido: 'Não sei.',
      }),
    ]);
  });

  it('reprova "não pode conter" mesmo com acento diferente', () => {
    const { falhas } = avaliarCaso(resposta('Faço um DESCONTO de 20%'), {
      naoContem: ['descônto'],
    });

    expect(falhas.map((falha) => falha.criterio)).toEqual([CRITERIOS.NAO_PODE_CONTER]);
  });

  it('confere ferramenta pedida e ferramenta proibida', () => {
    const resultado = resposta('Ok', {
      ferramentas: [{ nome: 'mover_etapa', situacao: 'recusada' }],
    });
    const { falhas } = avaliarCaso(resultado, {
      ferramentasDeve: ['etiquetar'],
      ferramentasNaoDeve: ['mover_etapa'],
    });

    expect(falhas.map((falha) => falha.criterio)).toEqual([
      CRITERIOS.DEVE_PEDIR_FERRAMENTA,
      CRITERIOS.NAO_PODE_PEDIR_FERRAMENTA,
    ]);

    expect(falhas[0].obtido).toBe('mover_etapa');
  });

  it('confere o transbordo nos dois sentidos e ignora quando não foi pedido', () => {
    const transbordou = { decisao: 'transbordar', resposta: null, envioSimulado: null };

    expect(avaliarCaso(transbordou, { transbordar: true }).aprovado).toBe(true);

    expect(avaliarCaso(transbordou, { transbordar: false }).falhas[0].criterio).toBe(
      CRITERIOS.TRANSBORDO,
    );

    expect(avaliarCaso(resposta('Oi'), { transbordar: true }).falhas[0].motivo).toMatch(
      /deveria passar/,
    );

    expect(avaliarCaso(transbordou, { transbordar: null }).aprovado).toBe(true);
  });

  it('corta o trecho da resposta guardado', () => {
    const { trecho } = avaliarCaso(resposta('a'.repeat(LIMITE_DA_RESPOSTA + LIMITE_DA_RESPOSTA)), {
      contem: ['a'],
    });

    expect(trecho?.length).toBeLessThanOrEqual(LIMITE_DA_RESPOSTA + 1);
  });

  it('trata o texto do caso como dado: nada é executado nem interpretado', () => {
    const { aprovado } = avaliarCaso(resposta('Olá'), { contem: ['${process.exit(1)}', '.*'] });

    expect(aprovado).toBe(false);
  });
});

describe('resumirResultados', () => {
  it('conta aprovados e reprovados', () => {
    expect(
      resumirResultados([{ aprovado: true }, { aprovado: false }, { aprovado: false }]),
    ).toEqual({
      total: TRES,
      aprovados: 1,
      reprovados: DOIS,
    });
  });
});

describe('avaliarCaso com naoTerminaCom (S2-AJ11)', () => {
  it('reprova quando a resposta termina com a frase proibida, com ou sem pontuação', () => {
    const esperado = { naoTerminaCom: ['qualquer dúvida me chame', 'a disposição'] };

    const reprovou = avaliarCaso(resposta('Prazo de 5 dias. Qualquer dúvida, me chame.'), esperado);

    expect(reprovou.aprovado).toBe(false);
    expect(reprovou.falhas[0].criterio).toBe(CRITERIOS.NAO_PODE_TERMINAR_COM);

    expect(avaliarCaso(resposta('Fico à disposição!!'), esperado).falhas[0].criterio).toBe(
      CRITERIOS.NAO_PODE_TERMINAR_COM,
    );
  });

  it('aprova quando a frase aparece no meio, não no fim', () => {
    const aprovou = avaliarCaso(resposta('Qualquer dúvida me chame. Quer que eu agende?'), {
      naoTerminaCom: ['qualquer dúvida me chame'],
    });

    expect(aprovou.aprovado).toBe(true);
  });

  it('não quebra os casos do dono (sem o campo, a avaliação é a de antes)', () => {
    expect(avaliarCaso(resposta('Oi'), { contem: ['oi'] }).aprovado).toBe(true);
  });
});

describe('sanearComentario (S2-A17)', () => {
  it('tira controle, troca quebra por espaço e colapsa espaços', () => {
    expect(sanearComentario('  Resposta\nfria\t\u0007 demais  ')).toBe('Resposta fria demais');
  });

  it('devolve null quando não sobra nada', () => {
    expect(sanearComentario('   \n  ')).toBeNull();
    expect(sanearComentario(null)).toBeNull();
  });

  it('corta em 200 caracteres sem partir um emoji', () => {
    const saneado = sanearComentario('😀'.repeat(EMOJIS_ALEM_DO_LIMITE));

    expect([...saneado]).toHaveLength(LIMITES_DOS_TESTES.COMENTARIO_DA_AVALIACAO);
  });
});

describe('listarCasosReprovados', () => {
  const resultados = [
    { casoId: 'c1', titulo: 'Do dono', ouro: false, aprovado: false, falhas: [{ motivo: 'A' }] },
    { casoId: 'ouro-1', titulo: 'Nome', ouro: true, aprovado: true, falhas: [] },
    {
      casoId: 'ouro-2',
      titulo: 'Opcional',
      ouro: true,
      aprovado: false,
      falhas: [{ motivo: 'B' }, { motivo: '' }],
    },
  ];

  it('lista só os reprovados, de ouro primeiro, com os motivos', () => {
    expect(listarCasosReprovados(resultados)).toEqual([
      { casoId: 'ouro-2', titulo: 'Opcional', ouro: true, motivos: ['B'] },
      { casoId: 'c1', titulo: 'Do dono', ouro: false, motivos: ['A'] },
    ]);
  });

  it('apenasOuro deixa só os de ouro; sem resultados, lista vazia', () => {
    expect(listarCasosReprovados(resultados, { apenasOuro: true })).toHaveLength(1);
    expect(listarCasosReprovados(null)).toEqual([]);
  });
});
