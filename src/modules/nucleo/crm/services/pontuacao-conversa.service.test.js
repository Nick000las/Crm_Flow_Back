import { describe, expect, it } from 'vitest';

import { faixaDaNota, tendenciaDaNota } from './pontuacao-conversa.service.js';
import { FAIXAS_DO_TENANT, NOTAS_E_FAIXAS, TENDENCIAS } from './testes/constants.js';

const FAIXAS = [...FAIXAS_DO_TENANT];
const NOTA_QUALQUER = 50;
const EM = '2026-03-10T12:00:00.000Z';
const historico = (notas) => notas.map((score) => ({ score, em: EM }));

describe('pontuação da conversa no CRM (S2-E06): faixa e tendência', () => {
  it.each(NOTAS_E_FAIXAS.map(({ score, chave }) => [score, chave]))(
    'a nota %s é da faixa %s (rótulo e cor do tenant)',
    (score, chave) => {
      expect(faixaDaNota(score, FAIXAS)).toMatchObject({ chave });
      expect(Object.keys(faixaDaNota(score, FAIXAS))).toEqual(['chave', 'rotulo', 'cor']);
    },
  );

  it('sem faixas, sem faixa', () => {
    expect(faixaDaNota(NOTA_QUALQUER, [])).toBeNull();
  });

  it.each(TENDENCIAS.map(({ notas, esperado }) => [JSON.stringify(notas), notas, esperado]))(
    'histórico %s: tendência %s',
    (_nome, notas, esperado) => {
      expect(tendenciaDaNota(historico(notas))).toBe(esperado);
    },
  );
});
