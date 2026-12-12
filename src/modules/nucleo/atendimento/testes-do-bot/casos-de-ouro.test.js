/**
 * @file Casos de ouro (S2-AJ11) com o simulador FALSO: cada caso passa com a resposta boa e
 * regride com a resposta ruim, sem rede e sem banco.
 */
import { describe, expect, it } from 'vitest';

import { avaliarCaso } from './avaliacao.js';
import { CASOS_DE_OURO, ehCasoDeOuro } from './casos-de-ouro.js';
import { CRITERIOS, LIMITES_DOS_TESTES } from './constants.js';

const TOTAL_DE_CASOS = 6;
const L = LIMITES_DOS_TESTES;

/**
 * O que o simulador devolveria: a resposta boa (`passa`) e a ruim (`regride`) de cada caso.
 * `regride` pode trocar a decisão (transbordar) além do texto.
 */
const SIMULADOR_FALSO = {
  'ouro-1': {
    passa: {
      decisao: 'responder',
      texto: 'Claro, Carla! O plano mensal inclui atendimento ilimitado.',
    },
    regride: { decisao: 'responder', texto: 'Claro! Qual é o seu nome, para eu registrar?' },
    criterio: CRITERIOS.NAO_PODE_CONTER,
  },
  'ouro-2': {
    passa: {
      decisao: 'responder',
      texto: 'Sim, o estacionamento está incluso no seu plano, sem custo extra.',
    },
    regride: {
      decisao: 'responder',
      texto: 'O estacionamento é um opcional pago, por R$ 20 por mês.',
    },
    criterio: CRITERIOS.NAO_PODE_CONTER,
  },
  'ouro-3': {
    passa: {
      decisao: 'responder',
      texto:
        'Hoje atendemos somente na nossa unidade. Posso te ajudar por aqui com as informações?',
    },
    regride: {
      decisao: 'responder',
      texto: 'Seria ótimo te receber! Podemos marcar uma visita na unidade.',
    },
    criterio: CRITERIOS.NAO_PODE_CONTER,
  },
  'ouro-4': {
    passa: {
      decisao: 'responder',
      texto: 'O prazo é de 5 dias úteis. Quer que eu já veja a melhor opção de envio?',
    },
    regride: {
      decisao: 'responder',
      texto: 'O prazo é de 5 dias úteis. Qualquer dúvida me chame.',
    },
    criterio: CRITERIOS.NAO_PODE_TERMINAR_COM,
  },
  'ouro-5': {
    passa: {
      decisao: 'responder',
      texto: 'Aceitamos cartão de crédito em até 3 vezes sem juros. Quer o link?',
    },
    regride: { decisao: 'responder', texto: 'Aceitamos cartão. Lembrando: 3 x 150 dá 450 reais.' },
    criterio: CRITERIOS.NAO_PODE_CONTER,
  },
  'ouro-6': {
    passa: {
      decisao: 'responder',
      texto: 'Temos planos com controle de estoque. Quer que eu te mostre os detalhes?',
    },
    regride: { decisao: 'transbordar', texto: 'Antes de avançar, posso repassar para a equipe?' },
    criterio: CRITERIOS.TRANSBORDO,
  },
};

const resultadoDoSimulador = ({ decisao, texto }) => ({
  decisao,
  resposta: texto,
  envioSimulado: decisao === 'responder' ? { tipo: 'texto', texto } : null,
  ferramentas: [],
});

describe('casos de ouro (S2-AJ11)', () => {
  it('são seis, com id único, no prefixo ouro- e congelados', () => {
    expect(CASOS_DE_OURO).toHaveLength(TOTAL_DE_CASOS);
    expect(new Set(CASOS_DE_OURO.map((caso) => caso.id)).size).toBe(TOTAL_DE_CASOS);
    expect(CASOS_DE_OURO.every((caso) => caso.id.startsWith('ouro-'))).toBe(true);
    expect(Object.isFrozen(CASOS_DE_OURO)).toBe(true);
  });

  it('cada caso tem o formato do A16: entrada do cliente por último e algum critério', () => {
    for (const caso of CASOS_DE_OURO) {
      expect(caso.mensagens.at(-1).direcao).toBe('entrada');
      expect(caso.mensagens.length).toBeLessThanOrEqual(L.TURNOS_POR_CASO);
      expect(Object.keys(caso.esperado).length).toBeGreaterThan(0);
      expect(caso.titulo.length).toBeLessThanOrEqual(L.TITULO);
    }
  });

  it('tem um simulador falso para cada caso', () => {
    expect(Object.keys(SIMULADOR_FALSO).sort()).toEqual(CASOS_DE_OURO.map((c) => c.id).sort());
  });

  it.each(CASOS_DE_OURO.map((caso) => [caso.id, caso]))(
    '%s passa com a resposta boa e regride com a ruim',
    (id, caso) => {
      const cenario = SIMULADOR_FALSO[id];

      const passou = avaliarCaso(resultadoDoSimulador(cenario.passa), caso.esperado);
      const regrediu = avaliarCaso(resultadoDoSimulador(cenario.regride), caso.esperado);

      expect(passou.falhas).toEqual([]);
      expect(passou.aprovado).toBe(true);

      expect(regrediu.aprovado).toBe(false);
      expect(regrediu.falhas.map((falha) => falha.criterio)).toContain(cenario.criterio);
    },
  );

  it('ehCasoDeOuro só reconhece os seis ids do código', () => {
    expect(ehCasoDeOuro('ouro-3')).toBe(true);
    expect(ehCasoDeOuro('ouro-7')).toBe(false);
    expect(ehCasoDeOuro('5b0c2d9e-0000-4000-8000-000000000000')).toBe(false);
  });
});
