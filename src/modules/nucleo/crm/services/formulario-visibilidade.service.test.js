/**
 * @file Testes de quem vê o quê num formulário respondido (FM4/FM5), com os schemas simulados.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { obterSchemaCampos } from './field-schema.service.js';
import { regraDeVisibilidade } from './formulario-visibilidade.service.js';
import { obterSchemaDoPapel } from './permissoes.service.js';

vi.mock('./field-schema.service.js', () => ({ obterSchemaCampos: vi.fn() }));
vi.mock('./permissoes.service.js', () => ({ obterSchemaDoPapel: vi.fn() }));

beforeEach(() => {
  vi.resetAllMocks();
  obterSchemaDoPapel.mockResolvedValue({ campos: [{ id: 'visivel' }] });
  obterSchemaCampos.mockResolvedValue({ campos: [{ id: 'visivel' }, { id: 'oculto' }] });
});

describe('regraDeVisibilidade', () => {
  it('OPERADOR não vê campo oculto, sensível removido nem pergunta sensível', async () => {
    const regra = await regraDeVisibilidade('t', 'OPERADOR');

    expect(regra.gestao).toBe(false);
    expect(regra.veCampo('visivel')).toBe(true);
    expect(regra.veCampo('oculto', { sensivel: false })).toBe(false);
    expect(regra.veCampo('removido', { sensivel: true })).toBe(false);
    expect(regra.veCampo('removido', { sensivel: false })).toBe(true);
    expect(regra.vePergunta(true)).toBe(false);
    expect(regra.vePergunta(false)).toBe(true);
  });

  it.each(['DONO', 'MASTER'])('%s vê tudo', async (papel) => {
    const regra = await regraDeVisibilidade('t', papel);

    expect(regra.veCampo('oculto', { sensivel: true })).toBe(true);
    expect(regra.vePergunta(true)).toBe(true);
  });
});
