import { describe, expect, it } from 'vitest';

import { CHECAGENS, validarRegistroDeChecagens } from './checagens.js';
import { COMPONENTES } from './constants.js';

const checagem = async () => ({ ok: true, latenciaMs: 1 });
const completo = () => Object.fromEntries(COMPONENTES.map(({ chave }) => [chave, checagem]));

describe('registro de checagens', () => {
  it('cobre exatamente os componentes da página e é congelado', () => {
    expect(Object.keys(CHECAGENS).sort()).toEqual(COMPONENTES.map((item) => item.chave).sort());
    expect(Object.isFrozen(CHECAGENS)).toBe(true);
  });

  it('falta ou sobra de componente falha ao carregar', () => {
    const semApi = completo();

    delete semApi.api;


    expect(() => validarRegistroDeChecagens(semApi)).toThrow(/faltando: api/);

    expect(() => validarRegistroDeChecagens({ ...completo(), extra: checagem })).toThrow(
      /sobrando: extra/,
    );

    expect(validarRegistroDeChecagens(completo())).toBeTruthy();
  });
});
