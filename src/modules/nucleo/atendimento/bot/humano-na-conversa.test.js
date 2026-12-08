/**
 * @file Regras puras do bot na conversa (S1-D07): humano na conversa, motivo do bot calado e as
 * ações que a tela oferece.
 */
import { describe, expect, it } from 'vitest';

import { MOTIVOS_DO_BOT_CALADO } from './bot-na-conversa.constants.js';
import { acoesDoBot, humanoNaConversa, motivoDoBotCalado } from './humano-na-conversa.js';

const PRAZO = new Date('2026-12-08T13:00:00Z');

/** @param {object} [extra] */
const sinais = (extra = {}) => ({
  status: 'aberta',
  modoIa: 'shadow',
  pausadoAte: null,
  pausadoPorLoop: false,
  aguardandoHumano: false,
  humanoNaConversa: false,
  ...extra,
});

describe('humanoNaConversa', () => {
  it('saída humana depois da devolução cala', () => {
    expect(humanoNaConversa({ ultimaSaidaManual: true, ultimaDecisao: null })).toBe(true);
  });

  it('transbordo pendente cala; sem ele, a rodada antiga transbordada não cala', () => {
    expect(
      humanoNaConversa({
        ultimaSaidaManual: false,
        ultimaDecisao: 'responder',
        transbordoPendente: true,
      }),
    ).toBe(true);

    expect(
      humanoNaConversa({
        ultimaSaidaManual: false,
        ultimaDecisao: 'transbordar',
        transbordoPendente: false,
      }),
    ).toBe(false);
  });

  it('sem o sinal, vale a última rodada (lado conservador)', () => {
    expect(humanoNaConversa({ ultimaSaidaManual: false, ultimaDecisao: 'transbordar' })).toBe(true);
    expect(humanoNaConversa({ ultimaSaidaManual: false, ultimaDecisao: 'responder' })).toBe(false);
  });
});

describe('motivoDoBotCalado e acoesDoBot', () => {
  it.each([
    [sinais({ status: 'resolvida' }), MOTIVOS_DO_BOT_CALADO.CONVERSA_RESOLVIDA],
    [sinais({ modoIa: 'desativado', pausadoAte: PRAZO }), MOTIVOS_DO_BOT_CALADO.PAUSADO],
    [sinais({ modoIa: 'desativado' }), MOTIVOS_DO_BOT_CALADO.DESATIVADO],
    [sinais({ pausadoPorLoop: true }), MOTIVOS_DO_BOT_CALADO.PAUSADO_POR_LOOP],
    [sinais({ aguardandoHumano: true }), MOTIVOS_DO_BOT_CALADO.AGUARDANDO_HUMANO],
    [sinais({ humanoNaConversa: true }), MOTIVOS_DO_BOT_CALADO.HUMANO_NA_CONVERSA],
    [sinais(), null],
  ])('motivo %#', (entrada, esperado) => {
    expect(motivoDoBotCalado(entrada)).toBe(esperado);
  });

  it('devolver só quando algo que a devolução desfaz cala o bot', () => {
    expect(acoesDoBot(sinais(), null).podeDevolver).toBe(false);

    for (const extra of [
      { humanoNaConversa: true },
      { aguardandoHumano: true },
      { pausadoPorLoop: true },
      { modoIa: 'desativado', pausadoAte: PRAZO },
    ]) {
      const entrada = sinais(extra);

      expect(acoesDoBot(entrada, motivoDoBotCalado(entrada)).podeDevolver).toBe(true);
    }

    const desativado = sinais({ modoIa: 'desativado' });

    expect(acoesDoBot(desativado, motivoDoBotCalado(desativado)).podeDevolver).toBe(false);
  });

  it('pausar: aberta com o bot em shadow/autopilot, ou já pausada (troca o prazo)', () => {
    expect(acoesDoBot(sinais(), null).podePausar).toBe(true);

    expect(
      acoesDoBot(sinais({ modoIa: 'desativado', pausadoAte: PRAZO }), 'pausado').podePausar,
    ).toBe(true);

    expect(acoesDoBot(sinais({ modoIa: 'desativado' }), 'desativado').podePausar).toBe(false);

    expect(acoesDoBot(sinais({ status: 'resolvida' }), 'conversa_resolvida')).toEqual({
      podeDevolver: false,
      podePausar: false,
    });
  });
});
