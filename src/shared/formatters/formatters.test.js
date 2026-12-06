import { describe, expect, it } from 'vitest';

import { formatarTelefoneBR, formatarTelefoneInternacional } from './index.js';

describe('formatarTelefoneBR / internacional', () => {
  it.each([
    ['11987654321', '(11) 98765-4321'],
    ['1133334444', '(11) 3333-4444'],
    ['+14155550123', '+1 (415) 555-0123'],
    ['+351912345678', '+351912345678'],
    ['+5491155551234', '+5491155551234'],
  ])('%s → %s', (entrada, esperado) => {
    expect(formatarTelefoneBR(entrada)).toBe(esperado);
  });

  it('formatarTelefoneInternacional ignora máscara', () => {
    expect(formatarTelefoneInternacional('+1 415-555-0123')).toBe('+1 (415) 555-0123');
  });
});
