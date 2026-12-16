import { describe, expect, it } from 'vitest';

import { mesmoNumero, normalizarNumeroDeTeste, variantesDoNumero } from './whatsapp-de-teste.js';

describe('número de teste no WhatsApp (S2-A17)', () => {
  it('normaliza para dígitos com DDI 55 (celular de 13, fixo de 12)', () => {
    expect(normalizarNumeroDeTeste('+55 (11) 98765-4321')).toBe('5511987654321');
    expect(normalizarNumeroDeTeste('11 98765-4321')).toBe('5511987654321');
    expect(normalizarNumeroDeTeste('11 3456-7890')).toBe('551134567890');
  });

  it('recusa vazio, curto e longo demais', () => {
    expect(normalizarNumeroDeTeste('')).toBeNull();
    expect(normalizarNumeroDeTeste(undefined)).toBeNull();
    expect(normalizarNumeroDeTeste('1234-5678')).toBeNull();
    expect(normalizarNumeroDeTeste('55 11 91234-56789')).toBeNull();
  });

  it('a Meta pode entregar o celular sem o 9º dígito: as duas formas valem', () => {
    expect(variantesDoNumero('5511987654321').sort()).toEqual(['551187654321', '5511987654321']);
    expect(variantesDoNumero('551187654321').sort()).toEqual(['551187654321', '5511987654321']);
    expect(variantesDoNumero('551134567890')).toEqual(['551134567890']);
  });

  it('compara o waId com o número cadastrado', () => {
    expect(mesmoNumero('5511987654321', '5511987654321')).toBe(true);
    expect(mesmoNumero('551187654321', '5511987654321')).toBe(true);
    expect(mesmoNumero('5511999999999', '5511987654321')).toBe(false);
    expect(mesmoNumero('5511987654321', null)).toBe(false);
    expect(mesmoNumero(undefined, '5511987654321')).toBe(false);
  });
});
