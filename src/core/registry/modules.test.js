import { afterAll, describe, expect, it } from 'vitest';

import { MODULES } from '#api/modules.js';
import { assertModule } from '#core/types/module.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { dependentesDe, registrarModulos, validarModuleKeys } from './modules.js';

/**
 * M7.1: um módulo declara os módulos de que depende (`requer`). Contratar sem
 * a dependência, ou tirá-la da lista, dá 400; quem desliga um módulo pergunta
 * antes quem depende dele (`dependentesDe`).
 */

const rotas = () => undefined;
const crm = { key: 'crm', name: 'CRM', registerRoutes: rotas };
const financeiro = { key: 'financeiro', name: 'Financeiro', registerRoutes: rotas, requer: ['crm'] };
const kanban = { key: 'kanban', name: 'Kanban', registerRoutes: rotas };

describe('assertModule: requer', () => {
  it('aceita a lista de chaves', () => {
    expect(() => assertModule(financeiro)).not.toThrow();
  });

  it('recusa o que não é lista de texto', () => {
    expect(() => assertModule({ ...financeiro, requer: 'crm' })).toThrow(/requer/);
    expect(() => assertModule({ ...financeiro, requer: [''] })).toThrow(/requer/);
  });

  it('recusa depender de si mesmo', () => {
    expect(() => assertModule({ ...financeiro, requer: ['financeiro'] })).toThrow(/requer/);
  });
});

describe('validarModuleKeys: dependências', () => {
  afterAll(() => registrarModulos(MODULES));

  it('400 ao contratar o financeiro sem o CRM', () => {
    registrarModulos([crm, financeiro, kanban]);

    let erro;

    try {
      validarModuleKeys(['financeiro', 'kanban']);
    } catch (falha) {
      erro = falha;
    }

    expect(erro).toMatchObject({ statusCode: HTTP_STATUS.BAD_REQUEST });
    expect(erro.fields.modulosContratados[0]).toMatch(/exige o módulo "crm"/);
  });

  it('aceita com a dependência na lista', () => {
    registrarModulos([crm, financeiro, kanban]);

    expect(() => validarModuleKeys(['crm', 'financeiro'])).not.toThrow();
    expect(() => validarModuleKeys(['crm'])).not.toThrow();
  });

  it('dependentesDe devolve quem, entre os ativos, exige o módulo', () => {
    registrarModulos([crm, financeiro, kanban]);

    expect(dependentesDe('crm', ['crm', 'financeiro', 'kanban'])).toEqual(['financeiro']);
    expect(dependentesDe('crm', ['crm', 'kanban'])).toEqual([]);
    expect(dependentesDe('kanban', ['crm', 'financeiro', 'kanban'])).toEqual([]);
  });
});

describe('MODULES reais', () => {
  it('o financeiro está registrado e exige o CRM', () => {
    const modulo = MODULES.find((candidato) => candidato.key === 'financeiro');

    expect(modulo?.requer).toEqual(['crm']);
  });
});
