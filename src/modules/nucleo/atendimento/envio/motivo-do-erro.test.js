/**
 * @file Testes da função pura `motivoDoErro` (S1-A05, OPS-07): todo código do C9 tem texto, sem
 * código devolve null e código desconhecido devolve o texto genérico.
 */
import { describe, expect, it } from 'vitest';

import { CODIGOS_DO_CANAL } from '../canais/constants.js';
import { MOTIVOS_DA_TRANSCRICAO } from '../transcricao/constants.js';
import { MOTIVO_DO_ERRO_GENERICO, MOTIVOS_DO_ERRO } from './constants.js';
import { motivoDoErro } from './motivo-do-erro.js';

const TAMANHO_MINIMO = 10;
const CODIGO_NUMERICO = 131026;

describe('motivoDoErro', () => {
  it.each(Object.keys(CODIGOS_DO_CANAL))('%s tem texto próprio em português', (codigo) => {
    const motivo = motivoDoErro(codigo);

    expect(motivo).toBe(MOTIVOS_DO_ERRO[codigo]);
    expect(motivo).not.toBe(MOTIVO_DO_ERRO_GENERICO);

    expect(motivo.length).toBeGreaterThan(TAMANHO_MINIMO);
  });

  it('cobre a lista fechada do C9 sem sobra', () => {
    for (const codigo of Object.keys(CODIGOS_DO_CANAL)) {
      expect(Object.hasOwn(MOTIVOS_DO_ERRO, codigo)).toBe(true);
    }
  });

  it('cobre midia_indisponivel, gravado pelo job de mídia', () => {
    expect(motivoDoErro('midia_indisponivel')).toBe(MOTIVOS_DO_ERRO.midia_indisponivel);
  });

  it.each(Object.values(MOTIVOS_DA_TRANSCRICAO))(
    'cobre %s, gravado pela transcrição (S1-C05)',
    (codigo) => {
      expect(Object.hasOwn(MOTIVOS_DO_ERRO, codigo)).toBe(true);
      expect(motivoDoErro(codigo)).not.toBe(MOTIVO_DO_ERRO_GENERICO);
    },
  );

  it('cobre resultado_incerto e fora_da_janela (fila de envio e janela de 24 h)', () => {
    for (const codigo of ['resultado_incerto', 'fora_da_janela']) {
      expect(motivoDoErro(codigo)).toBe(MOTIVOS_DO_ERRO[codigo]);
    }
  });

  it('só tem texto para código que alguém grava (sem sobra)', () => {
    const gravados = new Set([
      ...Object.keys(CODIGOS_DO_CANAL),
      'midia_indisponivel',
      ...Object.values(MOTIVOS_DA_TRANSCRICAO),
    ]);

    expect(Object.keys(MOTIVOS_DO_ERRO).filter((codigo) => !gravados.has(codigo))).toEqual([]);
  });

  it.each([null, undefined])('sem código (%s) devolve null', (codigo) => {
    expect(motivoDoErro(codigo)).toBeNull();
  });

  it.each(['codigo_que_nao_existe', '', '131026', 'constructor', '__proto__'])(
    'código desconhecido (%s) devolve o texto genérico',
    (codigo) => {
      expect(motivoDoErro(codigo)).toBe(MOTIVO_DO_ERRO_GENERICO);
    },
  );

  it('valor que não é texto devolve o texto genérico', () => {
    expect(motivoDoErro(CODIGO_NUMERICO)).toBe(MOTIVO_DO_ERRO_GENERICO);
  });

  it('nenhum texto cita código da Meta nem termo técnico', () => {
    const proibidos = /\b(meta|api|token|webhook|http|\d{3,})\b/i;

    for (const texto of [...Object.values(MOTIVOS_DO_ERRO), MOTIVO_DO_ERRO_GENERICO]) {
      expect(texto).not.toMatch(proibidos);
    }
  });
});
