import { Prisma } from '@prisma/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { garantirFeature } from '#core/tenant/feature-flags.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import {
  contarOportunidadesDaLista,
  listarOportunidadesDaLista,
} from '../adapters/crm-oportunidades-lista.repository.js';
import { buscarPipelines } from '../adapters/crm-pipelines.repository.js';
import { CRM_FEATURES } from '../constants.js';
import { prepararFiltro } from './leads.service.js';
import { listarOportunidades } from './lista-oportunidades.service.js';
import { obterSchemaDoPapel } from './permissoes.service.js';
import { configuracaoDaPontuacao, notasDasPessoas } from './pontuacao-conversa.service.js';
import { pipelinesOcultos } from './visibilidade-pipeline.service.js';

vi.mock('#core/tenant/feature-flags.js', () => ({ garantirFeature: vi.fn() }));

vi.mock('../adapters/crm-oportunidades-lista.repository.js', () => ({
  listarOportunidadesDaLista: vi.fn(),
  contarOportunidadesDaLista: vi.fn(),
}));

vi.mock('../adapters/crm-pipelines.repository.js', () => ({ buscarPipelines: vi.fn() }));
vi.mock('../adapters/crm-quadro.repository.js', () => ({ RESPONSAVEL_DO_CARD: 'l.deal_dono_id' }));
vi.mock('./leads.service.js', () => ({ prepararFiltro: vi.fn() }));

vi.mock('./oportunidades.service.js', () => ({
  oportunidadeParaOPapel: (linha, { campos }) => ({
    id: linha.id,
    ...(campos.some((campo) => campo.chave === 'status') && { status: linha.status }),
    ...(campos.some((campo) => campo.chave === 'valor') && { valor: linha.amount }),
  }),
}));

vi.mock('./permissoes.service.js', () => ({ obterSchemaDoPapel: vi.fn() }));

// S2-E06: a nota da conversa (coberta em `pontuacao-conversa.db.test.js`).
vi.mock('./pontuacao-conversa.service.js', () => ({
  configuracaoDaPontuacao: vi.fn(),
  notasDasPessoas: vi.fn(),
}));

vi.mock('./visibilidade-pipeline.service.js', () => ({ pipelinesOcultos: vi.fn() }));

const TENANT = 'tenant-1';
const FUNIL = '0b6f0d5e-8f4a-4f6e-9a55-2d9b6f1c7a10';
const OCULTO = '1c7a0d5e-8f4a-4f6e-9a55-2d9b6f1c7a10';
const QUATRO = 4;
const TRES = 3;
const DOIS = 2;
const TAMANHO_PADRAO = 25;
const BASE = {
  situacao: 'ativas',
  ordem: 'atualizadoEm',
  direcao: 'desc',
  pagina: 1,
  tamanho: TAMANHO_PADRAO,
};
const campos = (...chaves) => ({ campos: chaves.map((chave) => ({ chave })) });

/** Cada chamada ao filtro de pessoas devolve uma condição identificável. */
function filtroDePessoas() {
  vi.mocked(prepararFiltro).mockImplementation(async (_tenant, filtro) => ({
    condicoes: [Prisma.sql`pessoa_ativa`, ...(filtro.busca ? [Prisma.sql`com_busca`] : [])],
  }));
}

describe('listarOportunidades (S2-012)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    filtroDePessoas();
    vi.mocked(obterSchemaDoPapel).mockResolvedValue(campos('status', 'valor'));
    vi.mocked(pipelinesOcultos).mockResolvedValue([]);
    vi.mocked(configuracaoDaPontuacao).mockResolvedValue({ ativo: true, faixas: [] });
    vi.mocked(notasDasPessoas).mockResolvedValue({});
    vi.mocked(buscarPipelines).mockResolvedValue([{ id: FUNIL }, { id: OCULTO }]);
    vi.mocked(listarOportunidadesDaLista).mockResolvedValue([]);
    vi.mocked(contarOportunidadesDaLista).mockResolvedValue(0);
  });

  it('pagina pelo deslocamento e devolve o total do banco', async () => {
    vi.mocked(listarOportunidadesDaLista).mockResolvedValue([
      { id: 'a', status: 'novo', pessoa_nome: 'Ana', pipeline_nome: 'Vendas', etapa_nome: 'Novo' },
    ]);

    vi.mocked(contarOportunidadesDaLista).mockResolvedValue(QUATRO);

    const resposta = await listarOportunidades(TENANT, { ...BASE, pagina: DOIS, tamanho: TRES });
    const [, { limite, deslocamento }] = vi.mocked(listarOportunidadesDaLista).mock.calls[0];

    expect([limite, deslocamento]).toEqual([TRES, TRES]);
    expect(resposta).toMatchObject({ total: QUATRO, pagina: DOIS, tamanho: TRES });

    expect(resposta.itens[0]).toMatchObject({
      id: 'a',
      pessoaNome: 'Ana',
      funilNome: 'Vendas',
      etapaNome: 'Novo',
      ultimaInteracaoEm: null,
    });
  });

  it('funil oculto para o papel é 404, como se não existisse', async () => {
    vi.mocked(pipelinesOcultos).mockResolvedValue([OCULTO]);

    await expect(
      listarOportunidades(TENANT, { ...BASE, pipelineId: OCULTO }, { papel: 'OPERADOR' }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });
  });

  it('funil que não existe no tenant é 404', async () => {
    await expect(
      listarOportunidades(TENANT, { ...BASE, pipelineId: '2d8b0d5e-8f4a-4f6e-9a55-2d9b6f1c7a10' }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });

    expect(listarOportunidadesDaLista).not.toHaveBeenCalled();
  });

  it('sem o campo Valor, o papel não ordena por ele (400) e a etapa some junto do status', async () => {
    vi.mocked(obterSchemaDoPapel).mockResolvedValue(campos());

    await expect(listarOportunidades(TENANT, { ...BASE, ordem: 'valor' })).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
    });

    vi.mocked(listarOportunidadesDaLista).mockResolvedValue([{ id: 'a', etapa_nome: 'Novo' }]);

    const { itens } = await listarOportunidades(TENANT, BASE);

    expect(itens[0]).not.toHaveProperty('etapaNome');
    expect(itens[0]).not.toHaveProperty('valor');
  });

  it('arquivadas e lixeira exigem a flag crm.arquivo; as ativas não consultam', async () => {
    await listarOportunidades(TENANT, BASE);
    expect(garantirFeature).not.toHaveBeenCalled();

    await listarOportunidades(TENANT, { ...BASE, situacao: 'lixeira' });
    expect(garantirFeature).toHaveBeenCalledWith(TENANT, CRM_FEATURES.ARQUIVO);
  });

  it('a busca consulta o filtro de pessoas com e sem o texto (o título entra por fora)', async () => {
    await listarOportunidades(TENANT, { ...BASE, busca: 'ana', responsavelId: FUNIL });

    const filtros = vi.mocked(prepararFiltro).mock.calls.map(([, filtro]) => filtro);

    expect(filtros.some((filtro) => filtro.busca === 'ana')).toBe(true);
    expect(filtros.some((filtro) => !filtro.busca)).toBe(true);
    expect(filtros.every((filtro) => filtro.usuarioResponsavelId === FUNIL)).toBe(true);

    const [, { condicoes }] = vi.mocked(listarOportunidadesDaLista).mock.calls[0];
    const texto = condicoes.map((condicao) => condicao.sql).join(' | ');

    expect(texto).toContain('l.deal_titulo ILIKE');
    expect(texto).toContain('com_busca');
  });

  it('funis ocultos entram como exclusão nas condições', async () => {
    vi.mocked(pipelinesOcultos).mockResolvedValue([OCULTO]);

    await listarOportunidades(TENANT, BASE, { papel: 'OPERADOR' });

    const [, { condicoes }] = vi.mocked(listarOportunidadesDaLista).mock.calls[0];

    expect(condicoes.map((condicao) => condicao.sql).join(' ')).toContain('<> ALL');
  });
});
