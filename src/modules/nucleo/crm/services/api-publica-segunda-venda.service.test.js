import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AppError } from '#core/errors/app-error.js';
import { moduloAtivo } from '#core/tenant/module-access.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { buscarSituacaoDaPessoa } from '../adapters/crm-api-publica.repository.js';
import {
  buscarOportunidadeAbertaNoPipeline,
  comTravaDaSegundaVenda,
} from '../adapters/crm-destino-oportunidade.repository.js';
import { buscarStatusDoPipeline } from '../adapters/crm-options.repository.js';
import { ACOES_CRM } from '../constants.js';
import { exigir, podeExecutar } from './acoes.service.js';
import { obterDestinoOportunidade, registrarOportunidadeDaAcao } from './api-publica.service.js';
import { resolverDestino } from './destino-oportunidade.service.js';
import {
  criarOportunidade,
  editarOportunidade,
  listarOportunidadesDaPessoa,
  mudarStatusDaOportunidade,
} from './oportunidades.service.js';

/**
 * S1-B07 (C3 v2, D-C3-3): `obterDestinoOportunidade` e a regra de segunda venda de
 * `registrarOportunidadeDaAcao`, com o banco mockado. A trava e a corrida de verdade estão em
 * `segunda-venda.db.test.js`.
 */

vi.mock('#core/tenant/feature-flags.js', () => ({
  featureAtiva: vi.fn().mockResolvedValue(false),
  garantirFeature: vi.fn(),
}));

vi.mock('#core/tenant/module-access.js', () => ({ moduloAtivo: vi.fn() }));

vi.mock('../adapters/crm-api-publica.repository.js', () => ({
  buscarPessoasParaVinculoNoBanco: vi.fn(),
  buscarPessoasPorChaveDeTelefone: vi.fn(),
  buscarSituacaoDaPessoa: vi.fn(),
  comTravaDoTelefone: vi.fn(),
  comTravaNomeada: vi.fn(),
}));

vi.mock('../adapters/crm-destino-oportunidade.repository.js', () => ({
  buscarOportunidadeAbertaNoPipeline: vi.fn(),
  comTravaDaSegundaVenda: vi.fn(),
}));

vi.mock('../adapters/crm-catalogo.repository.js', () => ({ listarItens: vi.fn() }));
vi.mock('../adapters/crm-options.repository.js', () => ({ buscarStatusDoPipeline: vi.fn() }));
vi.mock('../adapters/crm-oportunidades.repository.js', () => ({ buscarOportunidade: vi.fn() }));
vi.mock('../adapters/leads.repository.js', () => ({ buscarLeadPorId: vi.fn() }));
vi.mock('./acoes.service.js', () => ({ exigir: vi.fn(), podeExecutar: vi.fn() }));
vi.mock('./atividades.service.js', () => ({ registrarAtividade: vi.fn() }));
vi.mock('./destino-oportunidade.service.js', () => ({ resolverDestino: vi.fn() }));
vi.mock('./duplicidade.service.js', () => ({ obterRegras: vi.fn() }));
vi.mock('./formulario-links.service.js', () => ({ criarLinkDoFormulario: vi.fn() }));

vi.mock('./leads.service.js', () => ({
  atualizarLeadExistente: vi.fn(),
  leadParaApi: vi.fn(),
  registrarNovoLead: vi.fn(),
}));

vi.mock('./listas.service.js', () => ({ buscadorDeTags: vi.fn() }));

vi.mock('./oportunidades.service.js', () => ({
  criarOportunidade: vi.fn(),
  editarOportunidade: vi.fn(),
  listarOportunidadesDaPessoa: vi.fn(),
  mudarStatusDaOportunidade: vi.fn(),
}));

vi.mock('./permissoes.service.js', () => ({
  garantirEscritaPermitida: vi.fn(),
  obterSchemaDoPapel: vi.fn(),
}));

vi.mock('./visibilidade-pipeline.service.js', () => ({
  garantirOportunidadeVisivel: vi.fn(),
  garantirPessoaVisivel: vi.fn(),
  pipelinesOcultos: vi.fn(),
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const BOT_ID = '00000000-0000-4000-8000-000000000002';
const PESSOA = '00000000-0000-4000-8000-000000000003';
const DEAL = '00000000-0000-4000-8000-000000000005';
const PIPELINE = '00000000-0000-4000-8000-000000000007';
const VALOR = 1500;
const ator = { tenantId: TENANT, usuarioId: BOT_ID, papel: ROLES.BOT, origem: 'bot' };
const ATIVA = { arquivada: false, naLixeira: false, anonimizada: false, optOut: false };
const DESTINO = { acao: 'lead_qualificado', pipelineId: PIPELINE, statusKey: 'proposta' };
const ETAPAS = [
  { key: 'novo', category: 'aberto', ativo: true },
  { key: 'proposta', category: 'aberto', ativo: true },
  { key: 'negociacao', category: 'aberto', ativo: true },
  { key: 'ganho', category: 'ganho', ativo: true },
];
const ATUALIZADA_EM = new Date('2026-12-01T10:00:00.000Z');

/** @param {Record<string, unknown>} [extras] */
const aberta = (extras = {}) => ({
  id: DEAL,
  status: 'novo',
  title: null,
  amount: null,
  updated_at: ATUALIZADA_EM,
  ...extras,
});

/** A oportunidade no formato de `oportunidadeParaOPapel`. */
const formatada = (extras = {}) => ({
  id: DEAL,
  pipelineId: PIPELINE,
  status: 'proposta',
  categoria: 'aberto',
  titulo: 'Plano',
  valor: VALOR,
  atualizadaEm: ATUALIZADA_EM,
  ...extras,
});

beforeEach(() => {
  vi.clearAllMocks();
  moduloAtivo.mockResolvedValue(true);
  exigir.mockResolvedValue(undefined);
  podeExecutar.mockResolvedValue(true);
  buscarSituacaoDaPessoa.mockResolvedValue(ATIVA);
  resolverDestino.mockResolvedValue({ destino: DESTINO, causa: null });
  buscarStatusDoPipeline.mockResolvedValue(ETAPAS);
  buscarOportunidadeAbertaNoPipeline.mockResolvedValue(undefined);
  listarOportunidadesDaPessoa.mockResolvedValue([formatada()]);
  mudarStatusDaOportunidade.mockResolvedValue({ ...formatada(), conflito: false, avisos: [] });

  comTravaDaSegundaVenda.mockImplementation(async (_tenant, _chave, executar) => ({
    travado: true,
    valor: await executar(),
  }));
});

describe('obterDestinoOportunidade', () => {
  it('devolve o destino que vale para o papel do ator, sem exigir ação', async () => {
    expect(await obterDestinoOportunidade(ator, { acao: 'lead_qualificado' })).toEqual(DESTINO);
    expect(resolverDestino).toHaveBeenCalledWith(TENANT, 'lead_qualificado', ROLES.BOT);
    expect(exigir).not.toHaveBeenCalled();
  });

  it('sem destino válido: null', async () => {
    resolverDestino.mockResolvedValue({ destino: null, causa: 'pipeline_inativo' });

    expect(await obterDestinoOportunidade(ator, { acao: 'lead_qualificado' })).toBeNull();
  });

  it('sem a ação: 400', async () => {
    await expect(obterDestinoOportunidade(ator, {})).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
      fields: { acao: [expect.any(String)] },
    });
  });
});

describe('registrarOportunidadeDaAcao', () => {
  const entrada = { acao: 'lead_qualificado', titulo: 'Plano', valor: VALOR };

  it('sem oportunidade aberta no pipeline: cria no destino, sob a trava da pessoa e do pipeline', async () => {
    criarOportunidade.mockResolvedValue(formatada());

    const resultado = await registrarOportunidadeDaAcao(ator, PESSOA, entrada);

    expect(resultado).toEqual({
      oportunidade: expect.objectContaining({ id: DEAL, pipelineId: PIPELINE, aberta: true }),
      criada: true,
      conflito: false,
      avisos: [],
    });

    expect(exigir).toHaveBeenCalledWith(ator, ACOES_CRM.OPORTUNIDADE_CRIAR);

    expect(comTravaDaSegundaVenda).toHaveBeenCalledWith(
      TENANT,
      { pessoaId: PESSOA, pipelineId: PIPELINE },
      expect.any(Function),
    );

    expect(criarOportunidade).toHaveBeenCalledWith(
      TENANT,
      PESSOA,
      { pipelineId: PIPELINE, status: 'proposta', titulo: 'Plano', valor: VALOR },
      BOT_ID,
      { papel: ROLES.BOT },
    );
  });

  it('com aberta: atualiza essa, preenche só o vazio e move para frente com a etapa conferida', async () => {
    buscarOportunidadeAbertaNoPipeline.mockResolvedValue(aberta({ title: 'Já tinha' }));

    const resultado = await registrarOportunidadeDaAcao(ator, PESSOA, entrada);

    expect(resultado).toMatchObject({ criada: false, conflito: false, avisos: [] });
    expect(criarOportunidade).not.toHaveBeenCalled();

    expect(editarOportunidade).toHaveBeenCalledWith(
      TENANT,
      DEAL,
      { valor: VALOR, expectedUpdatedAt: ATUALIZADA_EM.toISOString() },
      BOT_ID,
      { papel: ROLES.BOT },
    );

    expect(mudarStatusDaOportunidade).toHaveBeenCalledWith(
      TENANT,
      DEAL,
      { status: 'proposta' },
      BOT_ID,
      { papel: ROLES.BOT, statusEsperado: 'novo' },
    );
  });

  it('nunca move para trás nem fica parada à toa; título e valor preenchidos não mudam', async () => {
    buscarOportunidadeAbertaNoPipeline.mockResolvedValue(
      aberta({ status: 'negociacao', title: 'X', amount: '10.00' }),
    );

    const resultado = await registrarOportunidadeDaAcao(ator, PESSOA, entrada);

    expect(resultado.criada).toBe(false);
    expect(editarOportunidade).not.toHaveBeenCalled();
    expect(mudarStatusDaOportunidade).not.toHaveBeenCalled();

    buscarOportunidadeAbertaNoPipeline.mockResolvedValue(aberta({ status: 'proposta' }));

    await registrarOportunidadeDaAcao(ator, PESSOA, { acao: 'lead_qualificado' });

    expect(mudarStatusDaOportunidade).not.toHaveBeenCalled();
  });

  it('sem `oportunidade.mover`: não move e avisa', async () => {
    buscarOportunidadeAbertaNoPipeline.mockResolvedValue(aberta());
    podeExecutar.mockResolvedValue(false);

    const resultado = await registrarOportunidadeDaAcao(ator, PESSOA, { acao: 'lead_qualificado' });

    expect(mudarStatusDaOportunidade).not.toHaveBeenCalled();

    expect(resultado.avisos).toEqual([
      { codigo: 'ETAPA_NAO_MOVIDA', acao: ACOES_CRM.OPORTUNIDADE_MOVER },
    ]);
  });

  it('outra pessoa mexeu no meio: `conflito: true`, sem sobrescrever', async () => {
    buscarOportunidadeAbertaNoPipeline.mockResolvedValue(aberta());

    editarOportunidade.mockRejectedValue(
      new AppError({
        statusCode: HTTP_STATUS.CONFLICT,
        code: ERROR_CODES.RESOURCE_CONFLICT,
        message: 'mudou',
        details: { atual: {} },
      }),
    );

    mudarStatusDaOportunidade.mockRejectedValue(
      new AppError({
        statusCode: HTTP_STATUS.CONFLICT,
        code: ERROR_CODES.RESOURCE_CONFLICT,
        message: 'mudou',
        details: { motivo: 'status_mudou' },
      }),
    );

    const resultado = await registrarOportunidadeDaAcao(ator, PESSOA, entrada);

    expect(resultado).toMatchObject({ criada: false, conflito: true, avisos: [] });
  });

  it('outro 409 (ex.: oportunidade arquivada no meio) sobe', async () => {
    buscarOportunidadeAbertaNoPipeline.mockResolvedValue(aberta());

    editarOportunidade.mockRejectedValue(
      new AppError({
        statusCode: HTTP_STATUS.CONFLICT,
        code: ERROR_CODES.RESOURCE_CONFLICT,
        message: 'Restaure',
      }),
    );

    await expect(registrarOportunidadeDaAcao(ator, PESSOA, entrada)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.CONFLICT,
      message: 'Restaure',
    });
  });

  it('sem destino válido: 409 `destino_nao_configurado` com a causa, sem trava nem gravação', async () => {
    resolverDestino.mockResolvedValue({ destino: null, causa: 'etapa_inativa' });

    await expect(registrarOportunidadeDaAcao(ator, PESSOA, entrada)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.CONFLICT,
      code: ERROR_CODES.RESOURCE_CONFLICT,
      details: { motivo: 'destino_nao_configurado', causa: 'etapa_inativa' },
    });

    expect(comTravaDaSegundaVenda).not.toHaveBeenCalled();
    expect(criarOportunidade).not.toHaveBeenCalled();
  });

  it('sem `oportunidade.criar`: 403 antes de ler o destino', async () => {
    exigir.mockRejectedValue(
      new AppError({
        statusCode: HTTP_STATUS.FORBIDDEN,
        code: ERROR_CODES.FORBIDDEN,
        message: 'x',
      }),
    );

    await expect(registrarOportunidadeDaAcao(ator, PESSOA, entrada)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.FORBIDDEN,
    });

    expect(resolverDestino).not.toHaveBeenCalled();
  });

  it('pessoa arquivada: 409, sem trava', async () => {
    buscarSituacaoDaPessoa.mockResolvedValue({ ...ATIVA, arquivada: true });

    await expect(registrarOportunidadeDaAcao(ator, PESSOA, entrada)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.CONFLICT,
    });

    expect(comTravaDaSegundaVenda).not.toHaveBeenCalled();
  });

  it('trava ocupada além do limite: 409', async () => {
    comTravaDaSegundaVenda.mockResolvedValue({ travado: false });

    await expect(registrarOportunidadeDaAcao(ator, PESSOA, entrada)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.CONFLICT,
      fields: { oportunidade: [expect.any(String)] },
    });
  });
});
