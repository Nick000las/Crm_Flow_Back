import { beforeEach, describe, expect, it, vi } from 'vitest';

import { registrarExportacao } from '#core/acessos/exportacoes.js';
import { ROLES } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  buscarOportunidadesParaExportar,
  buscarTarefasParaExportar,
} from '../adapters/crm-exportacao.repository.js';
import { EXPORTACAO, TIPOS_EXPORTACAO } from '../constants.js';
import { colunasDoPapel, exportarRegistros } from './exportacao.service.js';
import { obterSchemaDoPapel } from './permissoes.service.js';
import { lerPlanilha } from './planilha.service.js';

vi.mock('#core/acessos/exportacoes.js', () => ({ registrarExportacao: vi.fn() }));
vi.mock('#core/tenant/feature-flags.js', () => ({ garantirFeature: vi.fn() }));

vi.mock('../adapters/crm-exportacao.repository.js', () => ({
  buscarOportunidadesParaExportar: vi.fn(),
  buscarTarefasParaExportar: vi.fn(),
  definirPermissaoDeExportar: vi.fn(),
  listarOperadoresComPermissao: vi.fn(),
  temPermissaoDeExportar: vi.fn(),
}));

vi.mock('./permissoes.service.js', () => ({
  obterSchemaDoPapel: vi.fn().mockResolvedValue({ campos: [] }),
}));

vi.mock('./visibilidade-pipeline.service.js', () => ({
  pipelinesOcultos: vi.fn().mockResolvedValue([]),
}));

const CTX = { tenantId: 't1', userId: 'u1', role: ROLES.DONO };
const BUSCA_DO_TIPO = {
  [TIPOS_EXPORTACAO.OPORTUNIDADES]: buscarOportunidadesParaExportar,
  [TIPOS_EXPORTACAO.TAREFAS]: buscarTarefasParaExportar,
};

beforeEach(() => vi.clearAllMocks());

describe.each(Object.values(TIPOS_EXPORTACAO).filter((tipo) => BUSCA_DO_TIPO[tipo]))(
  'exportarRegistros (%s) — limite de linhas',
  (tipo) => {
    it('acima do limite dá 400 e não registra nem gera arquivo', async () => {
      BUSCA_DO_TIPO[tipo].mockResolvedValue({ itens: [], total: EXPORTACAO.MAX_LINHAS + 1 });

      await expect(exportarRegistros(CTX, tipo, { formato: 'xlsx' })).rejects.toMatchObject({
        code: ERROR_CODES.VALIDATION_ERROR,
      });

      expect(BUSCA_DO_TIPO[tipo]).toHaveBeenCalledWith(
        CTX.tenantId,
        {},
        expect.objectContaining({ limite: EXPORTACAO.MAX_LINHAS }),
      );

      expect(registrarExportacao).not.toHaveBeenCalled();
    });

    it('no limite exato, exporta e registra', async () => {
      BUSCA_DO_TIPO[tipo].mockResolvedValue({ itens: [], total: EXPORTACAO.MAX_LINHAS });

      await exportarRegistros(CTX, tipo, { formato: 'xlsx' });

      expect(registrarExportacao).toHaveBeenCalledWith(
        expect.objectContaining({ tipo, quantidade: 0 }),
      );
    });
  },
);

describe('colunas e filtros que o papel vê (oportunidades)', () => {
  const TODOS = [
    'tituloOportunidade',
    'email',
    'telefone',
    'status',
    'valor',
    'dataPrevistaFechamento',
    'usuarioResponsavelId',
    'motivoPerda',
    'dataConversao',
  ];
  const semCampos = (...ocultos) =>
    obterSchemaDoPapel.mockResolvedValue({
      campos: TODOS.filter((chave) => !ocultos.includes(chave)).map((chave) => ({ chave })),
    });
  const chaves = async () =>
    (await colunasDoPapel(CTX.tenantId, ROLES.OPERADOR, TIPOS_EXPORTACAO.OPORTUNIDADES)).map(
      (coluna) => coluna.chave,
    );

  it('com todos os campos, todas as colunas saem', async () => {
    semCampos();

    expect(await chaves()).toContain('ganhaEm');
    expect(await chaves()).toContain('responsavel');
  });

  it('ganhaEm some se a data de conversão estiver oculta, mesmo com a etapa visível', async () => {
    semCampos('dataConversao');

    expect(await chaves()).toContain('etapa');
    expect(await chaves()).not.toContain('ganhaEm');
  });

  it.each([
    ['status', { status: 'proposta' }],
    ['status', { situacao: 'ganho' }],
  ])('filtro por campo oculto (%s) dá 400 antes da busca', async (oculto, filtro) => {
    semCampos(oculto);

    await expect(
      exportarRegistros({ ...CTX, role: ROLES.OPERADOR }, TIPOS_EXPORTACAO.OPORTUNIDADES, {
        formato: 'xlsx',
        filtro,
      }),
    ).rejects.toMatchObject({ code: ERROR_CODES.VALIDATION_ERROR });

    expect(buscarOportunidadesParaExportar).not.toHaveBeenCalled();
  });

  it('a linha sai mapeada nas colunas pedidas, com a situação em rótulo', async () => {
    semCampos();

    buscarOportunidadesParaExportar.mockResolvedValue({
      itens: [{ pessoa_nome: 'Ana', situacao: 'ganho' }],
      total: 1,
    });

    const arquivo = await exportarRegistros(CTX, TIPOS_EXPORTACAO.OPORTUNIDADES, {
      formato: 'xlsx',
      colunas: ['pessoaNome', 'situacao'],
    });
    const { colunas, linhas } = await lerPlanilha(arquivo);

    expect(colunas).toEqual(['Pessoa', 'Situação']);
    expect(linhas[0].valores).toEqual({ Pessoa: 'Ana', 'Situação': 'Ganha' });

    expect(registrarExportacao).toHaveBeenCalledWith(
      expect.objectContaining({ colunas: ['pessoaNome', 'situacao'], quantidade: 1 }),
    );
  });
});
