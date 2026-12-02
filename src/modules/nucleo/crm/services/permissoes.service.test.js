import { beforeEach, describe, expect, it, vi } from 'vitest';

import { featureAtiva, garantirFeature } from '#core/tenant/feature-flags.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';

import { substituirPermissoesDoPapel } from '../adapters/crm-field-permissions.repository.js';
import { CAMADA } from '../constants.js';
import { obterSchemaCampos } from './field-schema.service.js';
import {
  contatoNaBusca,
  garantirEscritaPermitida,
  identificadorVisivel,
  obterPermissoes,
  obterSchemaDoPapel,
  salvarPermissoes,
  schemaDoPapel,
} from './permissoes.service.js';

vi.mock('#core/tenant/feature-flags.js', () => ({
  featureAtiva: vi.fn(),
  garantirFeature: vi.fn(),
}));

vi.mock('../adapters/crm-field-permissions.repository.js', () => ({
  substituirPermissoesDoPapel: vi.fn(),
}));

vi.mock('./field-schema.service.js', () => ({
  obterSchemaCampos: vi.fn(),
  invalidarSchemaCampos: vi.fn(),
}));

const TENANT = '00000000-0000-0000-0000-000000000001';
const ID = {
  nome: '00000000-0000-0000-0000-0000000000a1',
  email: '00000000-0000-0000-0000-0000000000a2',
  telefone: '00000000-0000-0000-0000-0000000000a3',
  status: '00000000-0000-0000-0000-0000000000a4',
  cnpj: '00000000-0000-0000-0000-0000000000a5',
  salario: '00000000-0000-0000-0000-0000000000a6',
  motivo: '00000000-0000-0000-0000-0000000000a7',
};

const CAMPOS = [
  { id: ID.nome, chave: 'nome', label: 'Nome', tipo: 'texto', camada: CAMADA.CAMADA_1 },
  { id: ID.email, chave: 'email', label: 'E-mail', tipo: 'email', camada: CAMADA.CAMADA_1 },
  {
    id: ID.telefone,
    chave: 'telefone',
    label: 'Telefone',
    tipo: 'telefone',
    camada: CAMADA.CAMADA_1,
  },
  { id: ID.status, chave: 'status', label: 'Status', tipo: 'selecao', camada: CAMADA.CAMADA_1 },
  { id: ID.cnpj, chave: 'cnpj', label: 'CNPJ', tipo: 'cnpj', camada: CAMADA.CAMADA_2 },
  { id: ID.salario, chave: 'salario', label: 'Salário', tipo: 'numero', camada: CAMADA.CAMADA_3 },
  { id: ID.motivo, chave: 'motivo', label: 'Motivo', tipo: 'texto', camada: CAMADA.CAMADA_3 },
];
const resumo = (chave) => {
  const { id, label, tipo, camada } = /** @type {any} */ (
    CAMPOS.find((campo) => campo.chave === chave)
  );

  return { id, chave, label, tipo, camada };
};

const SCHEMA = {
  visibilidade: [],
  listas: {},
  campos: CAMPOS,
  definicoes: [
    { id: ID.salario, chave: 'salario', label: 'Salário', tipo: 'numero' },
    { id: ID.motivo, chave: 'motivo', label: 'Motivo', tipo: 'texto' },
  ],
  regras: [
    {
      id: 'r-motivo',
      kind: 'required_from_status',
      ativo: true,
      alvo: resumo('motivo'),
      condicao: { status: ['perdido'] },
      efeito: { obrigatorio: true },
    },
    {
      id: 'r-cnpj',
      kind: 'conditional',
      ativo: true,
      alvo: resumo('status'),
      condicao: { campo: resumo('cnpj'), operador: 'vazio' },
      efeito: { obrigatorio: true },
    },
  ],
  permissoes: [
    { field_id: ID.email, role: ROLES.OPERADOR, access: 'hidden' },
    { field_id: ID.cnpj, role: ROLES.OPERADOR, access: 'hidden' },
    { field_id: ID.salario, role: ROLES.OPERADOR, access: 'hidden' },
    { field_id: ID.motivo, role: ROLES.OPERADOR, access: 'view' },
    // Restringir o Nome não vale (sempre editável).
    { field_id: ID.nome, role: ROLES.OPERADOR, access: 'hidden' },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  featureAtiva.mockResolvedValue(true);
  garantirFeature.mockResolvedValue(undefined);
  obterSchemaCampos.mockResolvedValue(SCHEMA);
});

describe('schemaDoPapel', () => {
  const doOperador = schemaDoPapel(/** @type {any} */ (SCHEMA), ROLES.OPERADOR);

  it('oculto sai de campos e definições; o resto ganha `acesso`; Nome nunca é restringido', () => {
    expect(doOperador.campos.map((campo) => [campo.chave, campo.acesso])).toEqual([
      ['nome', 'edit'],
      ['telefone', 'edit'],
      ['status', 'edit'],
      ['motivo', 'view'],
    ]);

    expect(doOperador.definicoes.map((definicao) => definicao.chave)).toEqual(['motivo']);
  });

  it('regras: só as que o papel cumpre (alvo editável, condição sobre campo visível)', () => {
    expect(doOperador.regras).toEqual([]);
  });

  it('DONO e MASTER: o schema intacto', () => {
    expect(schemaDoPapel(/** @type {any} */ (SCHEMA), ROLES.DONO)).toBe(SCHEMA);
    expect(schemaDoPapel(/** @type {any} */ (SCHEMA), ROLES.MASTER)).toBe(SCHEMA);
  });

  it('busca textual: e-mail oculto sai; identificador oculto sai', () => {
    expect(contatoNaBusca(doOperador)).toEqual({ email: false, telefone: true });
    expect(identificadorVisivel({ chave: 'cnpj' }, doOperador)).toBeNull();
    expect(identificadorVisivel({ chave: 'telefone' }, doOperador)).toEqual({ chave: 'telefone' });
  });
});

describe('obterSchemaDoPapel', () => {
  it('sem a flag ou sem papel: o schema inteiro', async () => {
    expect(await obterSchemaDoPapel(TENANT, undefined)).toBe(SCHEMA);
    featureAtiva.mockResolvedValue(false);
    expect(await obterSchemaDoPapel(TENANT, ROLES.OPERADOR)).toBe(SCHEMA);
  });
});

describe('garantirEscritaPermitida', () => {
  const doOperador = schemaDoPapel(/** @type {any} */ (SCHEMA), ROLES.OPERADOR);

  it('"só ver" ou oculto no payload (inclusive null) → 403 com os campos', () => {
    expect(() =>
      garantirEscritaPermitida(doOperador, {
        nome: 'Ana',
        email: null,
        customFields: { motivo: 'x' },
      }),
    ).toThrow(
      expect.objectContaining({
        statusCode: HTTP_STATUS.FORBIDDEN,
        fields: { email: [expect.any(String)], motivo: [expect.any(String)] },
      }),
    );
  });

  it('chave omitida passa; o que ele edita passa', () => {
    expect(() =>
      garantirEscritaPermitida(doOperador, {
        nome: 'Ana',
        telefone: '11999999999',
        email: undefined,
      }),
    ).not.toThrow();
  });

  it('sem restrição (DONO): nada é conferido', () => {
    expect(() =>
      garantirEscritaPermitida(/** @type {any} */ (SCHEMA), { email: 'a@x.com' }),
    ).not.toThrow();
  });
});

describe('salvarPermissoes', () => {
  it('grava só as restrições e devolve a matriz', async () => {
    const resposta = await salvarPermissoes(TENANT, {
      OPERADOR: { [ID.cnpj]: 'hidden', [ID.status]: 'edit', [ID.motivo]: 'view' },
    });

    expect(substituirPermissoesDoPapel).toHaveBeenCalledWith(TENANT, 'OPERADOR', [
      { campoId: ID.cnpj, acesso: 'hidden' },
      { campoId: ID.motivo, acesso: 'view' },
    ]);

    expect(resposta.campos.find((campo) => campo.chave === 'nome')).toMatchObject({
      podeRestringir: false,
    });
  });

  it('400: Nome restringido, campo inexistente, e-mail e telefone travados juntos', async () => {
    const invalido = { statusCode: HTTP_STATUS.BAD_REQUEST };

    await expect(
      salvarPermissoes(TENANT, { OPERADOR: { [ID.nome]: 'view' } }),
    ).rejects.toMatchObject(invalido);

    await expect(
      salvarPermissoes(TENANT, { OPERADOR: { [TENANT]: 'view' } }),
    ).rejects.toMatchObject(invalido);

    await expect(
      salvarPermissoes(TENANT, { OPERADOR: { [ID.email]: 'hidden', [ID.telefone]: 'view' } }),
    ).rejects.toMatchObject(invalido);

    expect(substituirPermissoesDoPapel).not.toHaveBeenCalled();
  });
});

describe('BOT (C2): lista de permitidos', () => {
  const COM_LINHAS_DO_BOT = {
    ...SCHEMA,
    campos: CAMPOS.map((campo) => (campo.chave === 'cnpj' ? { ...campo, sensivel: true } : campo)),
    permissoes: [
      ...SCHEMA.permissoes,
      { field_id: ID.email, role: ROLES.BOT, access: 'edit' },
      { field_id: ID.status, role: ROLES.BOT, access: 'view' },
    ],
  };

  it('sem linha, tudo oculto — inclusive o Nome; as linhas do OPERADOR não contam', () => {
    const doBot = schemaDoPapel(/** @type {any} */ (COM_LINHAS_DO_BOT), ROLES.BOT);

    expect(doBot.campos.map((campo) => [campo.chave, campo.acesso])).toEqual([
      ['email', 'edit'],
      ['status', 'view'],
    ]);

    expect(doBot.definicoes).toEqual([]);

    expect(() => garantirEscritaPermitida(doBot, { nome: 'Ana' })).toThrow(
      expect.objectContaining({ statusCode: HTTP_STATUS.FORBIDDEN }),
    );

    expect(() => garantirEscritaPermitida(doBot, { email: 'a@x.com' })).not.toThrow();
  });

  it('sensível sem liberação explícita fica oculto', () => {
    const doBot = schemaDoPapel(/** @type {any} */ (COM_LINHAS_DO_BOT), ROLES.BOT);

    expect(doBot.campos.map((campo) => campo.chave)).not.toContain('cnpj');
  });

  it('papel desconhecido não vê nada (nunca "tudo liberado")', () => {
    expect(schemaDoPapel(/** @type {any} */ (COM_LINHAS_DO_BOT), 'VISITANTE').campos).toEqual([]);
  });

  it('linhas valem com `crm.assistente`, mesmo sem `crm.permissoes`; sem ela, nada', async () => {
    obterSchemaCampos.mockResolvedValue(COM_LINHAS_DO_BOT);
    featureAtiva.mockImplementation(async (_tenant, flag) => flag === 'crm.assistente');

    expect(
      (await obterSchemaDoPapel(TENANT, ROLES.BOT)).campos.map((campo) => campo.chave),
    ).toEqual(['email', 'status']);

    featureAtiva.mockResolvedValue(false);
    expect((await obterSchemaDoPapel(TENANT, ROLES.BOT)).campos).toEqual([]);
  });

  it('matriz: coluna BOT só com a flag, padrão `hidden`, inclusive o Nome', async () => {
    featureAtiva.mockImplementation(async (_tenant, flag) => flag === 'crm.assistente');

    const soBot = await obterPermissoes(TENANT);

    expect(soBot.papeis).toEqual([ROLES.BOT]);

    expect(soBot.campos.find((campo) => campo.chave === 'nome').acessos).toEqual({
      BOT: 'hidden',
    });

    featureAtiva.mockResolvedValue(true);

    const ambas = await obterPermissoes(TENANT);

    expect(ambas.papeis).toEqual([ROLES.OPERADOR, ROLES.BOT]);
    expect(ambas.campos.every((campo) => campo.acessos.BOT === 'hidden')).toBe(true);

    featureAtiva.mockImplementation(async (_tenant, flag) => flag === 'crm.permissoes');
    expect((await obterPermissoes(TENANT)).papeis).toEqual([ROLES.OPERADOR]);
  });

  it('PUT do BOT grava `view`/`edit`; Nome e contato não têm regra; `hidden` é o padrão', async () => {
    await salvarPermissoes(TENANT, {
      BOT: {
        [ID.nome]: 'edit',
        [ID.email]: 'hidden',
        [ID.telefone]: 'hidden',
        [ID.status]: 'view',
      },
    });

    expect(garantirFeature).toHaveBeenCalledWith(TENANT, 'crm.assistente');

    expect(substituirPermissoesDoPapel).toHaveBeenCalledWith(TENANT, ROLES.BOT, [
      { campoId: ID.nome, acesso: 'edit' },
      { campoId: ID.status, acesso: 'view' },
    ]);
  });

  it('PUT com papel de flag desligada: o 403 da flag, sem gravar', async () => {
    garantirFeature.mockRejectedValue(
      Object.assign(new Error('desligada'), { statusCode: HTTP_STATUS.FORBIDDEN }),
    );

    await expect(salvarPermissoes(TENANT, { BOT: { [ID.nome]: 'edit' } })).rejects.toMatchObject({
      statusCode: HTTP_STATUS.FORBIDDEN,
    });

    expect(substituirPermissoesDoPapel).not.toHaveBeenCalled();
  });
});
