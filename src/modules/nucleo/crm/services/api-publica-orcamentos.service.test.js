import { beforeEach, describe, expect, it, vi } from 'vitest';

import { erroNaoEncontrado } from '#core/errors/app-error.js';
import { garantirFeature } from '#core/tenant/feature-flags.js';
import { moduloAtivo } from '#core/tenant/module-access.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { ACOES_CRM, CRM_FEATURES } from '../constants.js';
import { exigir } from './acoes.service.js';
import { criarOrcamentoRascunho, obterOrcamento } from './api-publica-orcamentos.service.js';
import { criarOrcamento, hojeDoTenant, obterOrcamento as obter } from './orcamentos.service.js';
import { garantirOportunidadeVisivel } from './visibilidade-pipeline.service.js';

vi.mock('#core/db/tenantClient.js', () => ({ getTenantClient: vi.fn() }));

vi.mock('#core/tenant/feature-flags.js', () => ({
  featureAtiva: vi.fn(),
  garantirFeature: vi.fn(),
}));

vi.mock('#core/tenant/module-access.js', () => ({ moduloAtivo: vi.fn() }));
vi.mock('./acoes.service.js', () => ({ exigir: vi.fn() }));

vi.mock('./orcamentos.service.js', () => ({
  criarOrcamento: vi.fn(),
  hojeDoTenant: vi.fn(),
  obterOrcamento: vi.fn(),
}));

vi.mock('./visibilidade-pipeline.service.js', () => ({
  garantirOportunidadeVisivel: vi.fn(),
  garantirPessoaVisivel: vi.fn(),
  pipelinesOcultos: vi.fn(),
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const USUARIO = '00000000-0000-4000-8000-000000000002';
const DEAL = '00000000-0000-4000-8000-000000000003';
const ORCAMENTO = '00000000-0000-4000-8000-000000000004';
const ITEM = '00000000-0000-4000-8000-000000000005';
const bot = { tenantId: TENANT, usuarioId: USUARIO, papel: ROLES.BOT, origem: 'bot' };
const entrada = { itens: [{ catalogoItemId: ITEM, quantidade: 1 }] };

beforeEach(() => {
  vi.resetAllMocks();
  moduloAtivo.mockResolvedValue(true);
  hojeDoTenant.mockResolvedValue('2026-12-24');
  criarOrcamento.mockResolvedValue({ id: ORCAMENTO });
  obter.mockResolvedValue({ id: ORCAMENTO, oportunidadeId: DEAL });
});

describe('criarOrcamentoRascunho', () => {
  it('validade padrão de 15 dias, sem exceder o teto, com o autor do ator', async () => {
    await criarOrcamentoRascunho(bot, DEAL, entrada);

    expect(garantirFeature).toHaveBeenCalledWith(TENANT, CRM_FEATURES.ORCAMENTOS);
    expect(exigir).toHaveBeenCalledWith(expect.anything(), ACOES_CRM.ORCAMENTO_CRIAR);
    expect(garantirOportunidadeVisivel).toHaveBeenCalledWith(TENANT, DEAL, ROLES.BOT);

    expect(criarOrcamento).toHaveBeenCalledWith(
      TENANT,
      DEAL,
      expect.objectContaining({ validade: '2027-01-08', excederTeto: false }),
      { usuarioId: USUARIO, papel: ROLES.BOT },
    );
  });

  it('entrada não pode pedir excesso de teto', async () => {
    await expect(
      criarOrcamentoRascunho(bot, DEAL, { ...entrada, excederTeto: true }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.BAD_REQUEST });

    expect(criarOrcamento).not.toHaveBeenCalled();
  });

  it('CRM desligado: 403 MODULE_NOT_ENABLED', async () => {
    moduloAtivo.mockResolvedValue(false);

    await expect(criarOrcamentoRascunho(bot, DEAL, entrada)).rejects.toMatchObject({
      code: ERROR_CODES.MODULE_NOT_ENABLED,
    });

    expect(criarOrcamento).not.toHaveBeenCalled();
  });

  it('negócio oculto ou de outro tenant: 404 e nada é criado', async () => {
    garantirOportunidadeVisivel.mockRejectedValue(erroNaoEncontrado('x'));

    await expect(criarOrcamentoRascunho(bot, DEAL, entrada)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
    });

    expect(criarOrcamento).not.toHaveBeenCalled();
  });
});

describe('obterOrcamento (API pública)', () => {
  it('BOT precisa de pessoa.ler e da visibilidade do negócio', async () => {
    await expect(obterOrcamento(bot, ORCAMENTO)).resolves.toMatchObject({ id: ORCAMENTO });

    expect(exigir).toHaveBeenCalledWith(expect.anything(), ACOES_CRM.PESSOA_LER);
    expect(obter).toHaveBeenCalledWith(TENANT, { orcamentoId: ORCAMENTO });
    expect(garantirOportunidadeVisivel).toHaveBeenCalledWith(TENANT, DEAL, ROLES.BOT);
  });

  it('pessoa da equipe não passa pela ação do bot', async () => {
    await obterOrcamento({ ...bot, papel: ROLES.OPERADOR }, ORCAMENTO);

    expect(exigir).not.toHaveBeenCalled();
  });

  it('negócio oculto ao papel: 404', async () => {
    garantirOportunidadeVisivel.mockRejectedValue(erroNaoEncontrado('x'));

    await expect(obterOrcamento(bot, ORCAMENTO)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
    });
  });
});
