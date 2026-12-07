import { describe, expect, it } from 'vitest';

import { LIMITES_DO_LOOP, MOTIVOS_DO_LOOP } from './constants.js';
import { detectarLoop, normalizarParaComparar } from './loop.js';

const AUTOMATICA = 'Obrigado pela mensagem! Retornaremos em breve.';

/** @param {object} [extra] */
const sinais = (extra = {}) => ({
  textoAtual: 'Qual o horário de vocês?',
  respostasNaJanelaCurta: 0,
  respostasNaJanelaLonga: 0,
  ultimasRespostasDoBot: ['Abrimos das 9h às 18h.'],
  entradasRecentes: ['Qual o horário de vocês?'],
  ...extra,
});

describe('detectarLoop (SEG-15)', () => {
  it('conversa normal: null', () => {
    expect(detectarLoop(sinais())).toBeNull();
  });

  it('respostas demais na janela curta ou longa: limite_de_respostas', () => {
    expect(
      detectarLoop(
        sinais({ respostasNaJanelaCurta: LIMITES_DO_LOOP.MAX_RESPOSTAS_NA_JANELA_CURTA }),
      ),
    ).toBe(MOTIVOS_DO_LOOP.LIMITE_DE_RESPOSTAS);

    expect(
      detectarLoop(
        sinais({ respostasNaJanelaLonga: LIMITES_DO_LOOP.MAX_RESPOSTAS_NA_JANELA_LONGA }),
      ),
    ).toBe(MOTIVOS_DO_LOOP.LIMITE_DE_RESPOSTAS);

    expect(
      detectarLoop(
        sinais({ respostasNaJanelaCurta: LIMITES_DO_LOOP.MAX_RESPOSTAS_NA_JANELA_CURTA - 1 }),
      ),
    ).toBeNull();
  });

  it('o cliente devolve uma resposta do bot (acento, caixa e pontuação não importam): eco', () => {
    expect(
      detectarLoop(
        sinais({
          textoAtual: 'abrimos das 9h as 18h',
          ultimasRespostasDoBot: ['Olá!', 'Abrimos das 9h às 18h.'],
        }),
      ),
    ).toBe(MOTIVOS_DO_LOOP.ECO);
  });

  it('a mesma mensagem chega 3 vezes: repeticao', () => {
    const tres = Array.from({ length: LIMITES_DO_LOOP.REPETICOES }, () => AUTOMATICA);

    expect(detectarLoop(sinais({ textoAtual: AUTOMATICA, entradasRecentes: tres }))).toBe(
      MOTIVOS_DO_LOOP.REPETICAO,
    );

    expect(
      detectarLoop(sinais({ textoAtual: AUTOMATICA, entradasRecentes: tres.slice(1) })),
    ).toBeNull();
  });

  it('texto curto ("ok", "sim") não conta como eco nem repetição', () => {
    expect(
      detectarLoop(
        sinais({
          textoAtual: 'sim',
          ultimasRespostasDoBot: ['Sim'],
          entradasRecentes: ['sim', 'sim', 'sim', 'sim'],
        }),
      ),
    ).toBeNull();
  });

  it('normalizarParaComparar', () => {
    expect(normalizarParaComparar('  Olá,   AÇÃO! ')).toBe('ola acao');
    expect(normalizarParaComparar(null)).toBe('');
  });
});
