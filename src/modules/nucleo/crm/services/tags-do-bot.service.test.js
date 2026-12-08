import { beforeEach, describe, expect, it, vi } from 'vitest';

import { moduloAtivo } from '#core/tenant/module-access.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';

import { ACOES_CRM, TAGS_DO_BOT, TIPOS_LISTA } from '../constants.js';
import { podeExecutar } from './acoes.service.js';
import { listarTagsDoBot } from './api-publica.service.js';
import { obterSchemaDoPapel } from './permissoes.service.js';

/**
 * S1-B09 (CRM-05): `listarTagsDoBot`, as tags que o Assistente pode propor numa rodada. Só as
 * ativas, com `tag.alterar` e o campo Tags liberado para edição na coluna BOT.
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

const TAGS = [
  { key: 'vip', label: 'VIP', ativo: true },
  { key: 'antiga', label: 'Antiga', ativo: false },
  { key: 'parceiro', label: 'Parceiro', ativo: true },
];

/** @param {Map<string, unknown>} [restritos] */
const schema = (restritos = new Map()) => ({
  campos: [],
  restritos,
  listas: { [TIPOS_LISTA.TAG]: TAGS },
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(moduloAtivo).mockResolvedValue(true);
  vi.mocked(podeExecutar).mockResolvedValue(true);
  vi.mocked(obterSchemaDoPapel).mockResolvedValue(/** @type {any} */ (schema()));
});

describe('listarTagsDoBot', () => {
  it('só as ativas, com chave e rótulo, na ordem da lista', async () => {
    expect(await listarTagsDoBot(ator)).toEqual({
      tags: [
        { chave: 'vip', rotulo: 'VIP' },
        { chave: 'parceiro', rotulo: 'Parceiro' },
      ],
    });

    expect(podeExecutar).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: TENANT }),
      ACOES_CRM.TAG_ALTERAR,
    );

    expect(obterSchemaDoPapel).toHaveBeenCalledWith(TENANT, ROLES.BOT);
  });

  it('sem `tag.alterar`: lista vazia, sem ler o schema', async () => {
    vi.mocked(podeExecutar).mockResolvedValue(false);

    expect(await listarTagsDoBot(ator)).toEqual({ tags: [] });
    expect(obterSchemaDoPapel).not.toHaveBeenCalled();
  });

  it('campo Tags só para ver (ou oculto) na coluna BOT: lista vazia', async () => {
    vi.mocked(obterSchemaDoPapel).mockResolvedValue(
      /** @type {any} */ (
        schema(new Map([['tags', { acesso: 'view', label: 'Tags', camada: CAMADA_1 }]]))
      ),
    );

    expect(await listarTagsDoBot(ator)).toEqual({ tags: [] });
  });

  it('corta no teto', async () => {
    const muitas = Array.from({ length: TAGS_DO_BOT.MAXIMO + 1 }, (_, indice) => ({
      key: `t${indice}`,
      label: `T${indice}`,
      ativo: true,
    }));

    vi.mocked(obterSchemaDoPapel).mockResolvedValue(
      /** @type {any} */ ({
        campos: [],
        restritos: new Map(),
        listas: { [TIPOS_LISTA.TAG]: muitas },
      }),
    );

    expect((await listarTagsDoBot(ator)).tags).toHaveLength(TAGS_DO_BOT.MAXIMO);
  });

  it('só o ator BOT: pessoa da equipe leva 403', async () => {
    await expect(
      listarTagsDoBot({ ...ator, papel: ROLES.DONO, origem: 'usuario' }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.FORBIDDEN });

    expect(podeExecutar).not.toHaveBeenCalled();
  });
});
