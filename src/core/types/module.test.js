import { describe, expect, it } from 'vitest';

import { MODULES } from '#api/modules.js';
import {
  anonimizadoresDeTitular,
  autorizadorDeArquivo,
  obterApiPublica,
  registrarModulos,
} from '#core/registry/modules.js';

import { assertModule } from './module.js';

const base = { key: 'crm', name: 'CRM', registerRoutes() {} };

describe('assertModule — featureFlags e reconciliar', () => {
  it('aceita catálogo com o prefixo do módulo e reconciliar função', () => {
    expect(() =>
      assertModule({ ...base, featureFlags: ['crm.listas'], reconciliar: async () => [] }),
    ).not.toThrow();
  });

  it('rejeita flag sem o prefixo do módulo', () => {
    expect(() => assertModule({ ...base, featureFlags: ['kanban.x'] })).toThrow(
      /deve começar com "crm\."/,
    );
  });

  it('rejeita featureFlags que não é array e reconciliar que não é função', () => {
    expect(() => assertModule({ ...base, featureFlags: 'crm.x' })).toThrow(/array/);
    expect(() => assertModule({ ...base, reconciliar: 'sim' })).toThrow(/função/);
    expect(() => assertModule({ ...base, aoCriarTenant: 'sim' })).toThrow(/aoCriarTenant/);
    expect(() => assertModule({ ...base, aoCriarTenant: async () => {} })).not.toThrow();
    expect(() => assertModule({ ...base, aoLigarFeatures: 'sim' })).toThrow(/aoLigarFeatures/);
    expect(() => assertModule({ ...base, aoLigarFeatures: async () => {} })).not.toThrow();
  });

  it('registerPublicRoutes é opcional, mas se vier precisa ser função', () => {
    expect(() => assertModule({ ...base, registerPublicRoutes() {} })).not.toThrow();

    expect(() => assertModule({ ...base, registerPublicRoutes: '/f' })).toThrow(
      /registerPublicRoutes/,
    );
  });

  it('registerWebhooks é opcional, mas se vier precisa ser função', () => {
    expect(() => assertModule({ ...base, registerWebhooks() {} })).not.toThrow();

    expect(() => assertModule({ ...base, registerWebhooks: '/whatsapp' })).toThrow(
      /registerWebhooks/,
    );
  });

  it('registerAdminRoutes é opcional, mas se vier precisa ser função', () => {
    expect(() => assertModule({ ...base, registerAdminRoutes() {} })).not.toThrow();

    expect(() => assertModule({ ...base, registerAdminRoutes: '/admin' })).toThrow(
      /registerAdminRoutes/,
    );
  });

  it('valida os provedores de quadro e de entidade', () => {
    const metodos = (nomes) => Object.fromEntries(nomes.map((nome) => [nome, async () => []]));
    const quadro = {
      boardType: 'oportunidades',
      entidadeTipo: 'oportunidade',
      ...metodos([
        'listarQuadros',
        'listarColunas',
        'listarCards',
        'resumoColuna',
        'acoesPermitidas',
        'mover',
        'criar',
      ]),
    };
    const entidade = {
      tipo: 'oportunidade',
      ...metodos(['descrever', 'rotaFicha', 'resolverVinculos']),
    };

    expect(() => assertModule({ ...base, quadros: [quadro], entidades: [entidade] })).not.toThrow();

    expect(() => assertModule({ ...base, quadros: quadro })).toThrow(/deve ser um array/);

    expect(() => assertModule({ ...base, quadros: [{ ...quadro, mover: undefined }] })).toThrow(
      /método `mover`/,
    );

    expect(() => assertModule({ ...base, quadros: [{ ...quadro, entidadeTipo: '' }] })).toThrow(
      /`entidadeTipo`/,
    );

    expect(() =>
      assertModule({ ...base, entidades: [{ ...entidade, descrever: undefined }] }),
    ).toThrow(/método `descrever`/);
  });

  it('valida a fonte de eventos: objeto com as quatro funções', () => {
    const fonte = {
      tenantsComEventos: async () => [],
      ler: async () => [],
      lerPorIds: async () => [],
      limpar: async () => 0,
    };

    expect(() => assertModule({ ...base, fonteDeEventos: fonte })).not.toThrow();
    expect(() => assertModule({ ...base, fonteDeEventos: 'crm_event' })).toThrow(/objeto/);
    expect(() => assertModule({ ...base, fonteDeEventos: null })).toThrow(/objeto/);

    for (const metodo of Object.keys(fonte)) {
      expect(() =>
        assertModule({ ...base, fonteDeEventos: { ...fonte, [metodo]: undefined } }),
      ).toThrow(new RegExp(`fonteDeEventos\` exige o método \`${metodo}`));
    }
  });

  it('apiPublica é opcional; se vier, é um objeto não vazio só de funções', () => {
    expect(() => assertModule({ ...base, apiPublica: { ler: async () => null } })).not.toThrow();
    expect(() => assertModule({ ...base, apiPublica: 'crm' })).toThrow(/apiPublica` deve ser um/);
    expect(() => assertModule({ ...base, apiPublica: null })).toThrow(/objeto/);
    expect(() => assertModule({ ...base, apiPublica: [() => null] })).toThrow(/objeto/);
    expect(() => assertModule({ ...base, apiPublica: {} })).toThrow(/vazia/);

    expect(() => assertModule({ ...base, apiPublica: { ler: () => null, versao: 1 } })).toThrow(
      /apiPublica\.versao` deve ser função/,
    );
  });

  it('autorizarArquivo é opcional; se vier, é função', () => {
    expect(() => assertModule({ ...base, autorizarArquivo: () => true })).not.toThrow();

    expect(() => assertModule({ ...base, autorizarArquivo: true })).toThrow(
      /autorizarArquivo\(ator, arquivo\)` deve ser função/,
    );
  });

  it('autorizadorDeArquivo acha o gancho pela key; sem gancho ou sem módulo, null', () => {
    const gancho = () => true;

    registrarModulos([
      { ...base, autorizarArquivo: gancho },
      { ...base, key: 'sem_gancho' },
    ]);

    expect(autorizadorDeArquivo('crm')).toBe(gancho);
    expect(autorizadorDeArquivo('sem_gancho')).toBeNull();
    expect(autorizadorDeArquivo('nenhum')).toBeNull();
  });

  it('anonimizarTitular é opcional; se vier, é função', () => {
    expect(() =>
      assertModule({ ...base, anonimizarTitular: async () => ({ afetados: {} }) }),
    ).not.toThrow();

    expect(() => assertModule({ ...base, anonimizarTitular: 'sim' })).toThrow(
      /anonimizarTitular\(\{ tenantId, pessoaId \}\)` deve ser função/,
    );
  });

  it('anonimizadoresDeTitular lista só os módulos com o gancho, na ordem do registro', () => {
    const gancho = async () => ({ afetados: {} });

    registrarModulos([
      { ...base, key: 'sem_gancho' },
      { ...base, key: 'atendimento', anonimizarTitular: gancho },
    ]);

    expect(anonimizadoresDeTitular()).toEqual([{ chave: 'atendimento', anonimizar: gancho }]);
  });

  it('obterApiPublica acha a API pela key e lança sem módulo ou sem API', () => {
    const api = { ler: async () => null };

    registrarModulos([
      { ...base, apiPublica: api },
      { ...base, key: 'sem_api' },
    ]);

    expect(obterApiPublica('crm')).toBe(api);
    expect(() => obterApiPublica('sem_api')).toThrow(/sem `apiPublica`/);
    expect(() => obterApiPublica('nenhum')).toThrow(/não registrado/);
  });

  it('todo módulo registrado passa no contrato e as flags não se repetem', () => {
    const modulos = MODULES.map(assertModule);
    const flags = modulos.flatMap((modulo) => modulo.featureFlags ?? []);

    expect(new Set(flags).size).toBe(flags.length);
  });
});
