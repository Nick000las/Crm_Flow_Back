/**
 * @file Regras puras do envio de formulário pela conversa (S2-E02): situação, data curta e texto.
 */
import { describe, expect, it } from 'vitest';

import { dataCurta, situacaoDoEnvio, textoDoConvite } from './regras.js';

describe('situacaoDoEnvio (S2-E02)', () => {
  it('ativo e sem resposta: enviada', () => {
    expect(situacaoDoEnvio({ status: 'active', respondidoEm: null })).toBe('enviada');
  });

  it('respondido: preenchida, mesmo que o prazo tenha passado', () => {
    expect(
      situacaoDoEnvio({ status: 'submitted', respondidoEm: new Date('2026-12-10T12:00:00Z') }),
    ).toBe('preenchida');

    expect(situacaoDoEnvio({ status: 'expired', respondidoEm: new Date() })).toBe('preenchida');
  });

  it('vencido ou revogado: expirada', () => {
    expect(situacaoDoEnvio({ status: 'expired', respondidoEm: null })).toBe('expirada');
    expect(situacaoDoEnvio({ status: 'revoked', respondidoEm: null })).toBe('expirada');
  });

  it('link que não existe mais no CRM: expirada', () => {
    expect(situacaoDoEnvio(null)).toBe('expirada');
    expect(situacaoDoEnvio(undefined)).toBe('expirada');
  });
});

describe('dataCurta e textoDoConvite (S2-E02)', () => {
  it('data no fuso de São Paulo, dd/mm/aaaa', () => {
    // 02:30 UTC do dia 20 ainda é dia 19 em São Paulo (UTC-3).
    expect(dataCurta('2026-12-20T02:30:00Z')).toBe('19/12/2026');
  });

  it('texto leva o nome, o link e a validade, sem resposta nem campo de saúde', () => {
    const texto = textoDoConvite({
      nomeFormulario: 'Anamnese',
      url: 'https://app.test/f/abc',
      expiraEm: '2026-12-20T15:00:00Z',
    });

    expect(texto).toContain('Anamnese');
    expect(texto).toContain('https://app.test/f/abc');
    expect(texto).toContain('20/12/2026');
    expect(texto.endsWith('https://app.test/f/abc')).toBe(true);
  });
});
