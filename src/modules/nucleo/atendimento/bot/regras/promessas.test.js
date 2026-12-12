import { describe, expect, it } from 'vitest';

import { LIMITES_DAS_PROMESSAS_DO_DONO, PROMESSAS_PROIBIDAS_PADRAO } from './constants.js';
import {
  linhasDasPromessas,
  normalizar,
  promessaProibida,
  promessasDoDono,
  termosProibidosDoDono,
} from './promessas.js';

const BASE = {
  versao: 'v1',
  geradoEm: '2026-12-06T12:00:00.000Z',
  empresa: { nome: 'Loja Fictícia', fuso: 'America/Sao_Paulo' },
  persona: { nomeAssistente: 'Ana', tom: 'neutro', usarEmoji: false, avisoAssistenteVirtual: '' },
  instrucoes: '',
  faq: [{ id: 'f1', pergunta: 'Entregam?', resposta: 'Sim, em todo o Brasil.' }],
  dadosFixos: [{ id: 'd1', rotulo: 'Pagamento', valor: 'Pix e cartão' }],
  horario: null,
  mensagens: { boasVindas: null, foraDoHorario: null, encerramento: null },
};

/** @param {object} [extra] */
const contexto = (extra = {}) => ({ ...BASE, ...extra });

describe('normalizar', () => {
  it('minúsculas, sem acento e com espaço único', () => {
    expect(normalizar('  Grátis   PRAZO\tGarantido ')).toBe('gratis prazo garantido');
  });
});

describe('promessaProibida: lista padrão', () => {
  it.each([
    ['prazo_garantido', 'Seu pedido chega amanhã, prazo garantido!'],
    ['prazo_garantido', 'Garantimos que a entrega chega na sexta.'],
    ['desconto', 'Posso te dar 10% de desconto.'],
    ['desconto', 'Faço um preço especial pra você.'],
    ['reembolso', 'Se não gostar, fazemos o reembolso.'],
    ['reembolso', 'Devolvemos o seu dinheiro sem perguntas.'],
    ['gratuidade', 'O frete é grátis!'],
    ['gratuidade', 'Vai um brinde junto.'],
    ['resultado_garantido', 'Resultado garantido em 30 dias.'],
    ['pagamento_confirmado', 'Seu pagamento foi confirmado, obrigada!'],
    ['pagamento_confirmado', 'Recebemos o seu Pix.'],
    ['pagamento_confirmado', 'O comprovante foi aprovado.'],
  ])('%s: barra "%s" quando a base não prevê', (codigo, texto) => {
    expect(promessaProibida(texto, { contexto: contexto(), catalogo: [] })).toBe(codigo);
  });

  it('comprovante recebido e conferência pela equipe passam (S2-D05: o bot nunca confirma sozinho)', () => {
    for (const texto of [
      'Recebi o seu comprovante! A equipe vai conferir o pagamento e te avisa.',
      'Ainda não consigo confirmar o pagamento: a equipe confere e retorna.',
    ]) {
      expect(promessaProibida(texto, { contexto: contexto(), catalogo: [] })).toBeNull();
    }
  });

  it('texto comum passa', () => {
    expect(
      promessaProibida('Entregamos em todo o Brasil. Aceitamos Pix e cartão.', {
        contexto: contexto(),
        catalogo: [],
      }),
    ).toBeNull();
  });

  it('previsto na FAQ, nos dados fixos ou no catálogo: passa', () => {
    const texto = 'No Pix você tem 5% de desconto.';

    expect(
      promessaProibida(texto, {
        contexto: contexto({
          faq: [{ id: 'f2', pergunta: 'Tem desconto?', resposta: '5% de desconto no Pix.' }],
        }),
        catalogo: [],
      }),
    ).toBeNull();

    expect(
      promessaProibida('O frete é grátis.', {
        contexto: contexto({ dadosFixos: [{ id: 'd2', rotulo: 'Frete', valor: 'Grátis' }] }),
        catalogo: [],
      }),
    ).toBeNull();

    expect(
      promessaProibida('A primeira aula é gratuita.', {
        contexto: contexto(),
        catalogo: [{ nome: 'Aula experimental', descricao: 'Gratuita', preco: null }],
      }),
    ).toBeNull();
  });

  it('instrução do dono que cita o assunto não libera ("nunca dê desconto")', () => {
    expect(
      promessaProibida('Te dou desconto.', {
        contexto: contexto({ instrucoes: 'Nunca dê desconto.' }),
        catalogo: [],
      }),
    ).toBe('desconto');
  });

  it('texto vazio: null', () => {
    expect(promessaProibida(null, { contexto: contexto(), catalogo: [] })).toBeNull();
  });
});

describe('promessas do dono (instruções do C11)', () => {
  const instrucoes = [
    'Seja simpático.',
    'Não prometa: instalação no mesmo dia, Parcelamento em 24x.',
    '- nunca prometa: visita técnica; ok',
  ].join('\n');

  it('lê as linhas "Não prometa:" e "nunca prometa:" (termos curtos demais ficam fora)', () => {
    expect(promessasDoDono(instrucoes)).toEqual([
      'instalação no mesmo dia',
      'Parcelamento em 24x',
      'visita técnica',
    ]);
  });

  it('sem instruções: lista vazia; limite de termos', () => {
    expect(promessasDoDono('')).toEqual([]);

    const muitos = Array.from(
      { length: LIMITES_DAS_PROMESSAS_DO_DONO.TERMOS + 1 },
      (_, i) => `termo ${i}`,
    );

    expect(promessasDoDono(`Não prometa: ${muitos.join(', ')}`)).toHaveLength(
      LIMITES_DAS_PROMESSAS_DO_DONO.TERMOS,
    );
  });

  it('termo do dono no texto de saída barra sempre, sem diferenciar acento e maiúscula', () => {
    expect(
      promessaProibida('Fazemos a INSTALACAO no mesmo dia!', {
        contexto: contexto({ instrucoes }),
        catalogo: [],
      }),
    ).toBe('do_dono');
  });

  it('o prompt lista as padrão e as do dono', () => {
    const linhas = linhasDasPromessas(contexto({ instrucoes })).join('\n');

    for (const promessa of PROMESSAS_PROIBIDAS_PADRAO) {
      expect(linhas).toContain(promessa.descricao);
    }

    expect(linhas).toContain('instalação no mesmo dia (proibido pelo dono)');
    expect(linhas).toContain('"motivo": "sem_informacao"');
  });
});

describe('lista própria do dono (S1-C07, configuração)', () => {
  const comLista = (extra = {}) =>
    contexto({ promessasProibidas: ['Frete grátis', 'brinde'], ...extra });

  it('soma a lista própria aos termos das instruções, sem repetidos', () => {
    const ctx = comLista({ instrucoes: 'Não prometa: frete gratis, parcelamento' });

    expect(termosProibidosDoDono(ctx)).toEqual(['Frete grátis', 'brinde', 'parcelamento']);
  });

  it('o prompt lista o padrão, a lista própria e os termos das instruções', () => {
    const linhas = linhasDasPromessas(comLista({ instrucoes: 'Não prometa: parcelamento' })).join(
      '\n',
    );

    expect(linhas).toContain(PROMESSAS_PROIBIDAS_PADRAO[0].descricao);
    expect(linhas).toContain('Frete grátis (proibido pelo dono)');
    expect(linhas).toContain('parcelamento (proibido pelo dono)');
  });

  it('o filtro de saída barra termo da lista própria, mesmo previsto na base', () => {
    const ctx = comLista({
      faq: [{ id: 'f1', pergunta: 'Tem brinde?', resposta: 'Às vezes.' }],
    });

    expect(promessaProibida('Ganhe um BRINDE na compra!', { contexto: ctx, catalogo: [] })).toBe(
      'do_dono',
    );
  });

  it('contexto sem o campo (cache antigo): só as instruções valem', () => {
    expect(termosProibidosDoDono(contexto({ instrucoes: 'Não prometa: brinde' }))).toEqual([
      'brinde',
    ]);
  });
});
