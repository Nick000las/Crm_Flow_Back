import { describe, expect, it } from 'vitest';

import { LIMITES_DA_RODADA, MOTIVOS_DA_RODADA } from '../constants.js';
import {
  aplicarRegrasDeSaida,
  avisoDoAssistente,
  ehPrimeiraResposta,
  primeiroNome,
} from './regras-de-resposta.js';

const CONTEXTO = {
  versao: 'v1',
  geradoEm: '2026-12-06T12:00:00.000Z',
  empresa: { nome: '', fuso: 'America/Sao_Paulo' },
  persona: {
    nomeAssistente: 'Ana',
    tom: 'neutro',
    usarEmoji: false,
    avisoAssistenteVirtual: 'Sou o assistente virtual da empresa.',
  },
  instrucoes: '',
  faq: [],
  dadosFixos: [],
  horario: null,
  mensagens: { boasVindas: null, foraDoHorario: null, encerramento: null },
};

const ENTRADA = { direcao: 'entrada', texto: 'Oi' };
const SAIDA = { direcao: 'saida', texto: 'Olá' };

describe('ehPrimeiraResposta', () => {
  it.each([
    [null, [ENTRADA], true],
    [null, [SAIDA, ENTRADA], true],
    ['responder', [ENTRADA], true],
    ['responder', [SAIDA, ENTRADA], false],
  ])('última decisão %s, histórico %j: %s', (ultimaDecisao, historico, esperado) => {
    expect(ehPrimeiraResposta({ ultimaDecisao }, historico)).toBe(esperado);
  });
});

describe('avisoDoAssistente e primeiroNome', () => {
  it('padrão do C11: gera com o nome; sem empresa, sem "da"', () => {
    expect(avisoDoAssistente(CONTEXTO)).toBe('Sou Ana, assistente virtual.');
  });

  it('primeiro nome; sem nome, null', () => {
    expect(primeiroNome({ campos: { nome: '  João  Pedro ' } })).toBe('João');
    expect(primeiroNome({ campos: {} })).toBeNull();
    expect(primeiroNome(null)).toBeNull();
  });
});

describe('aplicarRegrasDeSaida', () => {
  it('aviso + resposta acima do limite do WhatsApp: transbordo por resposta inválida', () => {
    const resposta = 'x'.repeat(LIMITES_DA_RODADA.RESPOSTA_MAX);

    expect(
      aplicarRegrasDeSaida(
        { decisao: 'responder', resposta },
        { contexto: CONTEXTO, catalogo: [], primeiraResposta: true },
      ),
    ).toEqual({
      decisao: 'transbordar',
      resposta: null,
      motivo: MOTIVOS_DA_RODADA.RESPOSTA_INVALIDA,
      avisarCliente: false,
    });
  });

  it('transbordo sem aviso ao cliente não ganha o aviso de assistente', () => {
    expect(
      aplicarRegrasDeSaida(
        { decisao: 'transbordar', resposta: 'Vou chamar' },
        { contexto: CONTEXTO, catalogo: [], primeiraResposta: true },
      ),
    ).toMatchObject({ resposta: 'Vou chamar', avisarCliente: false });
  });
});
