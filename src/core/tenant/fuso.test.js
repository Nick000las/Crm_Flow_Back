/**
 * @file Testes de `fusoOuPadrao`: o fuso gravado vale; vazio ou inválido cai no padrão, nunca no
 * fuso do servidor.
 */
import { describe, expect, it } from 'vitest';

import { FUSO_HORARIO_PADRAO } from '#shared/constants/index.js';

import { fusoOuPadrao } from './fuso.js';

describe('fusoOuPadrao', () => {
  it('devolve o fuso gravado quando ele vale', () => {
    expect(fusoOuPadrao('Pacific/Kiritimati')).toBe('Pacific/Kiritimati');
  });

  it.each([undefined, null, '', 'Lugar/Nenhum'])('cai no padrão com %s', (gravado) => {
    expect(fusoOuPadrao(gravado)).toBe(FUSO_HORARIO_PADRAO);
  });
});
