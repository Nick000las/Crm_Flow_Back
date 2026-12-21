/* eslint-disable no-magic-numbers -- valores de exemplo dos casos de teste */
import { beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { registrarModulos } from '#core/registry/modules.js';
import { assertModule } from '#core/types/module.js';

import { assertTiposDeRegraValidos, tipoDeRegra, tiposDeRegra } from './registro.js';

const tipo = (extras = {}) => ({
  tipo: 'dono.comissao',
  titulo: 'Comissão',
  sensivel: true,
  schema: z.object({ percentual: z.number().int().min(0).max(100) }).strict(),
  exemplo: { percentual: 10 },
  previa: (dados) => ({ texto: `${dados.percentual}%`, exemplo: { base: 100 } }),
  ...extras,
});
const modulo = (key, tiposDeRegraDoModulo) => ({
  key,
  name: key,
  registerRoutes() {},
  ...(tiposDeRegraDoModulo && { tiposDeRegra: tiposDeRegraDoModulo }),
});

describe('registro de tipos de regra', () => {
  beforeEach(() => {
    registrarModulos([modulo('sem_tipo'), modulo('dono', [tipo()])]);
  });

  it('acha o tipo com o módulo dono', () => {
    expect(tipoDeRegra('dono.comissao')).toMatchObject({ titulo: 'Comissão', modulo: 'dono' });
    expect(tiposDeRegra().map((item) => item.tipo)).toEqual(['dono.comissao']);
  });

  it('tipo não registrado devolve undefined', () => {
    expect(tipoDeRegra('dono.inexistente')).toBeUndefined();
  });
});

describe('assertTiposDeRegraValidos', () => {
  it('aceita módulos sem tipo e tipos completos', () => {
    expect(() => assertTiposDeRegraValidos([modulo('a'), modulo('dono', [tipo()])])).not.toThrow();
  });

  it('recusa o mesmo tipo em dois módulos', () => {
    const repetido = tipo({ tipo: 'a.x' });

    expect(() =>
      assertTiposDeRegraValidos([modulo('a', [repetido]), modulo('b', [repetido])]),
    ).toThrow(/Tipo de regra duplicado: "a.x"/);
  });
});

describe('assertModule: tiposDeRegra', () => {
  const validar = (tipos) => assertModule(modulo('dono', tipos));

  it('aceita um tipo completo', () => {
    expect(() => validar([tipo()])).not.toThrow();
  });

  it('exige o prefixo da key do módulo, para dois módulos não colidirem', () => {
    expect(() => validar([tipo({ tipo: 'outro.comissao' })])).toThrow(/prefixado por "dono\."/);
  });

  it.each([
    ['titulo', { titulo: '' }],
    ['sensivel', { sensivel: 'sim' }],
    ['schema', { schema: {} }],
    ['previa', { previa: undefined }],
  ])('recusa %s inválido', (campo, extras) => {
    expect(() => validar([tipo(extras)])).toThrow(new RegExp(campo));
  });

  it('recusa um exemplo que o próprio esquema rejeita (falha na partida, não na primeira regra)', () => {
    expect(() => validar([tipo({ exemplo: { percentual: 500 } })])).toThrow(/exemplo/);
  });

  it('recusa uma prévia que não devolve texto e exemplo para o exemplo do tipo', () => {
    expect(() => validar([tipo({ previa: () => ({ texto: '' }) })])).toThrow(/previa/);
  });
});
