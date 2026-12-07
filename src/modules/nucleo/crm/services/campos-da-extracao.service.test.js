import { beforeEach, describe, expect, it, vi } from 'vitest';

import { moduloAtivo } from '#core/tenant/module-access.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';

import { ACOES_CRM } from '../constants.js';
import { podeExecutar } from './acoes.service.js';
import { listarCamposDaExtracao } from './api-publica.service.js';
import { obterSchemaDoPapel } from './permissoes.service.js';

/**
 * S1-C04 (ENT-14): `listarCamposDaExtracao`, os campos que o Assistente pode propor. Só os
 * liberados para editar na coluna BOT, fora das chaves com função própria e do tipo usuário.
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
const ator = { tenantId: TENANT, usuarioId: BOT_ID, papel: ROLES.BOT, origem: 'bot' };
const CAMADA_1 = 1;
const CAMADA_3 = 3;

const SCHEMA = {
  campos: [
    { chave: 'email', label: 'E-mail', tipo: 'email', camada: CAMADA_1, acesso: 'edit' },
    { chave: 'nome', label: 'Nome', tipo: 'texto', camada: CAMADA_1, acesso: 'view' },
    {
      chave: 'fonteLead',
      label: 'Origem',
      tipo: 'selecao',
      camada: CAMADA_1,
      acesso: 'edit',
      opcoes: ['site'],
      opcoesLista: [
        { key: 'site', label: 'Site', ativo: true },
        { key: 'antiga', label: 'Antiga', ativo: false },
      ],
    },
    { chave: 'tags', label: 'Tags', tipo: 'selecao_multipla', camada: CAMADA_1, acesso: 'edit' },
    { chave: 'leadScore', label: 'Score', tipo: 'numero', camada: CAMADA_1, acesso: 'edit' },
    { chave: 'porte', label: 'Porte', tipo: 'texto', camada: CAMADA_3, acesso: 'edit' },
    { chave: 'dono', label: 'Dono', tipo: 'usuario', camada: CAMADA_3, acesso: 'edit' },
  ],
  restritos: new Map([['nome', { acesso: 'view', label: 'Nome', camada: CAMADA_1 }]]),
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(moduloAtivo).mockResolvedValue(true);
  vi.mocked(podeExecutar).mockResolvedValue(true);
  vi.mocked(obterSchemaDoPapel).mockResolvedValue(/** @type {any} */ (SCHEMA));
});

describe('listarCamposDaExtracao', () => {
  it('só os liberados para editar, fora das chaves próprias e do tipo usuário', async () => {
    const { campos } = await listarCamposDaExtracao(ator);

    expect(campos).toEqual([
      { chave: 'email', rotulo: 'E-mail', tipo: 'email', opcoes: null },
      {
        chave: 'fonteLead',
        rotulo: 'Origem',
        tipo: 'selecao',
        opcoes: [{ chave: 'site', rotulo: 'Site' }],
      },
      { chave: 'porte', rotulo: 'Porte', tipo: 'texto', opcoes: null },
    ]);

    expect(podeExecutar).toHaveBeenCalledWith(ator, ACOES_CRM.PESSOA_EDITAR);
    expect(obterSchemaDoPapel).toHaveBeenCalledWith(TENANT, ROLES.BOT);
  });

  it('BOT sem `pessoa.editar`: nada a propor', async () => {
    vi.mocked(podeExecutar).mockResolvedValue(false);

    expect(await listarCamposDaExtracao(ator)).toEqual({ campos: [] });
    expect(obterSchemaDoPapel).not.toHaveBeenCalled();
  });

  it('só o ator BOT', async () => {
    await expect(
      listarCamposDaExtracao({ ...ator, papel: ROLES.DONO, origem: 'usuario' }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.FORBIDDEN });
  });
});
