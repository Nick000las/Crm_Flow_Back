import { beforeEach, describe, expect, it, vi } from 'vitest';

import { garantirFeature } from '#core/tenant/feature-flags.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import {
  atualizarOpcao as atualizarOpcaoRepository,
  contarUsos,
  excluirOpcao as excluirOpcaoRepository,
  inserirOpcoes,
  proximaPosicao,
  reordenarOpcoes,
} from '../adapters/crm-options.repository.js';
import { marcarPipelineEditado } from '../adapters/crm-pipelines.repository.js';
import { CATEGORIAS_STATUS, TIPOS_LISTA } from '../constants.js';
import { opcoesSemeadas } from '../testing/listas.fixture.js';
import { agruparPorLista, invalidarSchemaCampos } from './field-schema.service.js';
import {
  atualizarOpcao,
  categoriaDoStatus,
  chaveUnica,
  criarOpcao,
  excluirOpcao,
  gravarTagsNovas,
  reordenarLista,
  resolverOpcoesDoLead,
} from './listas.service.js';

vi.mock('../adapters/crm-options.repository.js', async () =>
  (await import('../testing/listas.fixture.js')).mockRepositorioOpcoes(),
);

vi.mock('../adapters/crm-pipelines.repository.js', () => ({ marcarPipelineEditado: vi.fn() }));

vi.mock('#core/tenant/feature-flags.js', () => ({ garantirFeature: vi.fn() }));

// O service lê as listas do resolver; aqui elas vêm direto da fixture,
// ajustável por teste.
let listas;

vi.mock('./field-schema.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  obterSchemaCampos: vi.fn(async () => ({ listas })),
  invalidarSchemaCampos: vi.fn(),
}));

const TENANT = 'tenant-1';
const USOS_PERDIDO = 3;
const POSICAO_FINAL = 7;
const PROBABILIDADE_QUALQUER = 30;
const FORA_DO_FIXO = 90;
const PROBABILIDADE_DO_ABERTO = 50;
const FORA_DO_PERDIDO = 20;
const DIAS_PARA_ESFRIAR = 2;
const CHAMADAS_ESPERADAS = 2;
const QUATRO_MUDANCAS = 4;

/** @param {string} kind @param {string} key */
const opcao = (kind, key) => listas[kind].find((item) => item.key === key);

/** @param {string} kind @param {string} key @param {object} ajuste */
function ajustar(kind, key, ajuste) {
  listas[kind] = listas[kind].map((item) => (item.key === key ? { ...item, ...ajuste } : item));
}

beforeEach(() => {
  vi.clearAllMocks();
  listas = agruparPorLista(opcoesSemeadas());
  contarUsos.mockResolvedValue(new Map());
  proximaPosicao.mockResolvedValue(POSICAO_FINAL);
});

describe('criarOpcao', () => {
  it('key = slug do nome, no fim da lista, e invalida o schema', async () => {
    await criarOpcao(TENANT, TIPOS_LISTA.FONTE_LEAD, {
      label: 'Feira de Negócios',
      color: '#123ABC',
    });

    expect(inserirOpcoes).toHaveBeenCalledWith(
      TENANT,
      TIPOS_LISTA.FONTE_LEAD,
      [
        {
          key: 'feira_de_negocios',
          label: 'Feira de Negócios',
          color: '#123ABC',
          category: null,
          probabilidadePadrao: null,
          staleDays: null,
          position: POSICAO_FINAL,
        },
      ],
      undefined,
    );

    expect(invalidarSchemaCampos).toHaveBeenCalledWith(TENANT);
  });

  it('probabilidade padrão (FC1): só status, e ganho e perdido são fixos', async () => {
    await expect(
      criarOpcao(TENANT, TIPOS_LISTA.FONTE_LEAD, {
        label: 'Feira',
        probabilidadePadrao: PROBABILIDADE_QUALQUER,
      }),
    ).rejects.toMatchObject({ fields: { probabilidadePadrao: expect.any(Array) } });

    await expect(
      criarOpcao(TENANT, TIPOS_LISTA.STATUS, {
        label: 'Fechado',
        category: CATEGORIAS_STATUS.GANHO,
        probabilidadePadrao: FORA_DO_FIXO,
      }),
    ).rejects.toMatchObject({ fields: { probabilidadePadrao: expect.any(Array) } });

    expect(inserirOpcoes).not.toHaveBeenCalled();

    inserirOpcoes.mockResolvedValueOnce([{ id: 'nova' }]);

    await criarOpcao(TENANT, TIPOS_LISTA.STATUS, {
      label: 'Demonstração',
      category: CATEGORIAS_STATUS.ABERTO,
      probabilidadePadrao: PROBABILIDADE_DO_ABERTO,
    });

    expect(inserirOpcoes.mock.calls[0][2][0]).toMatchObject({
      probabilidadePadrao: PROBABILIDADE_DO_ABERTO,
    });
  });

  it('slug que colide com uma key existente ganha sufixo (a key nunca é reaproveitada)', async () => {
    ajustar(TIPOS_LISTA.FONTE_LEAD, 'evento', { label: 'Evento antigo' });
    await criarOpcao(TENANT, TIPOS_LISTA.FONTE_LEAD, { label: 'Evento' });
    expect(inserirOpcoes.mock.calls[0][2][0].key).toBe('evento_2');
  });

  it('nome repetido na lista (sem diferenciar maiúscula) → 409', async () => {
    await expect(
      criarOpcao(TENANT, TIPOS_LISTA.FONTE_LEAD, { label: 'whatsapp' }),
    ).rejects.toMatchObject({
      statusCode: HTTP_STATUS.CONFLICT,
    });

    expect(inserirOpcoes).not.toHaveBeenCalled();
  });

  it('status exige categoria; outra lista não aceita categoria', async () => {
    await expect(
      criarOpcao(TENANT, TIPOS_LISTA.STATUS, { label: 'Pausado' }),
    ).rejects.toMatchObject({
      fields: { category: [expect.stringContaining('categoria')] },
    });

    await expect(
      criarOpcao(TENANT, TIPOS_LISTA.MOTIVO_PERDA, {
        label: 'Sumiu',
        category: CATEGORIAS_STATUS.PERDIDO,
      }),
    ).rejects.toMatchObject({ fields: { category: [expect.stringContaining('Status')] } });
  });
});

describe('criarOpcao com staleDays (S0-11)', () => {
  it('aberto grava os dias; fechado com dias → 400; sem o campo nasce desligado', async () => {
    inserirOpcoes.mockResolvedValue([{ id: 'nova' }]);

    await criarOpcao(TENANT, TIPOS_LISTA.STATUS, {
      label: 'Triagem',
      category: CATEGORIAS_STATUS.ABERTO,
      staleDays: DIAS_PARA_ESFRIAR,
    });

    expect(inserirOpcoes.mock.calls.at(-1)[2][0]).toMatchObject({ staleDays: DIAS_PARA_ESFRIAR });

    await expect(
      criarOpcao(TENANT, TIPOS_LISTA.STATUS, {
        label: 'Fechou',
        category: CATEGORIAS_STATUS.GANHO,
        staleDays: DIAS_PARA_ESFRIAR,
      }),
    ).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
      fields: { staleDays: expect.any(Array) },
    });

    await criarOpcao(TENANT, TIPOS_LISTA.STATUS, {
      label: 'Sem dias',
      category: CATEGORIAS_STATUS.ABERTO,
    });

    expect(inserirOpcoes.mock.calls.at(-1)[2][0]).toMatchObject({ staleDays: null });
  });

  it('sem a flag → 403 antes de gravar', async () => {
    const semFlag = Object.assign(new Error('flag'), { statusCode: HTTP_STATUS.FORBIDDEN });

    vi.mocked(garantirFeature).mockRejectedValueOnce(semFlag);
    inserirOpcoes.mockClear();

    await expect(
      criarOpcao(TENANT, TIPOS_LISTA.STATUS, {
        label: 'Triagem',
        category: CATEGORIAS_STATUS.ABERTO,
        staleDays: DIAS_PARA_ESFRIAR,
      }),
    ).rejects.toBe(semFlag);

    expect(inserirOpcoes).not.toHaveBeenCalled();
  });
});

describe('atualizarOpcao', () => {
  it('desativar o único status "perdido" ativo → 409; com outro perdido ativo, pode', async () => {
    const perdido = opcao(TIPOS_LISTA.STATUS, 'perdido');

    await expect(
      atualizarOpcao(TENANT, TIPOS_LISTA.STATUS, perdido.id, { ativo: false }),
    ).rejects.toMatchObject({
      statusCode: HTTP_STATUS.CONFLICT,
    });

    listas.status.push({ ...perdido, id: 'outro-perdido', key: 'desistiu', label: 'Desistiu' });
    atualizarOpcaoRepository.mockResolvedValueOnce({ ...perdido, ativo: false });

    await expect(
      atualizarOpcao(TENANT, TIPOS_LISTA.STATUS, perdido.id, { ativo: false }),
    ).resolves.toBeTruthy();
  });

  it('probabilidade padrão de perdido é 0: outro valor dá 400, mesmo mudando a categoria', async () => {
    const perdido = opcao(TIPOS_LISTA.STATUS, 'perdido');

    await expect(
      atualizarOpcao(TENANT, TIPOS_LISTA.STATUS, perdido.id, {
        probabilidadePadrao: FORA_DO_PERDIDO,
      }),
    ).rejects.toMatchObject({ fields: { probabilidadePadrao: expect.any(Array) } });

    const novo = opcao(TIPOS_LISTA.STATUS, 'novo');

    await expect(
      atualizarOpcao(TENANT, TIPOS_LISTA.STATUS, novo.id, {
        category: CATEGORIAS_STATUS.PERDIDO,
        probabilidadePadrao: FORA_DO_PERDIDO,
      }),
    ).rejects.toMatchObject({ fields: { probabilidadePadrao: expect.any(Array) } });

    expect(atualizarOpcaoRepository).not.toHaveBeenCalled();
  });

  it('dias para esfriar (S0-11): só status aberto; null desliga em qualquer um', async () => {
    const ganho = opcao(TIPOS_LISTA.STATUS, 'ganho');

    await expect(
      atualizarOpcao(TENANT, TIPOS_LISTA.STATUS, ganho.id, { staleDays: DIAS_PARA_ESFRIAR }),
    ).rejects.toMatchObject({ fields: { staleDays: expect.any(Array) } });

    expect(atualizarOpcaoRepository).not.toHaveBeenCalled();

    const novo = opcao(TIPOS_LISTA.STATUS, 'novo');

    atualizarOpcaoRepository.mockResolvedValue(novo);
    await atualizarOpcao(TENANT, TIPOS_LISTA.STATUS, novo.id, { staleDays: DIAS_PARA_ESFRIAR });
    await atualizarOpcao(TENANT, TIPOS_LISTA.STATUS, ganho.id, { staleDays: null });
    expect(atualizarOpcaoRepository).toHaveBeenCalledTimes(CHAMADAS_ESPERADAS);
  });

  it('gravar dias sem a flag crm.inatividade → 403, antes de gravar; sem staleDays a flag nem é consultada', async () => {
    const novo = opcao(TIPOS_LISTA.STATUS, 'novo');
    const semFlag = Object.assign(new Error('flag'), { statusCode: HTTP_STATUS.FORBIDDEN });

    vi.mocked(garantirFeature).mockRejectedValueOnce(semFlag);

    await expect(
      atualizarOpcao(TENANT, TIPOS_LISTA.STATUS, novo.id, { staleDays: null }),
    ).rejects.toBe(semFlag);

    expect(garantirFeature).toHaveBeenCalledWith(TENANT, 'crm.inatividade');
    expect(atualizarOpcaoRepository).not.toHaveBeenCalled();

    vi.mocked(garantirFeature).mockClear();
    atualizarOpcaoRepository.mockResolvedValue(novo);
    await atualizarOpcao(TENANT, TIPOS_LISTA.STATUS, novo.id, { label: 'Outro' });
    expect(garantirFeature).not.toHaveBeenCalled();
  });

  it('mudar a categoria do único "ganho" pra aberto também é barrado', async () => {
    const ganho = opcao(TIPOS_LISTA.STATUS, 'ganho');

    await expect(
      atualizarOpcao(TENANT, TIPOS_LISTA.STATUS, ganho.id, { category: CATEGORIAS_STATUS.ABERTO }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.CONFLICT });
  });

  it('renomear muda só o label — a categoria (e as regras por ela) segue a mesma', async () => {
    const perdido = opcao(TIPOS_LISTA.STATUS, 'perdido');

    atualizarOpcaoRepository.mockResolvedValueOnce({ ...perdido, label: 'Não fechou' });
    await atualizarOpcao(TENANT, TIPOS_LISTA.STATUS, perdido.id, { label: 'Não fechou' });

    expect(atualizarOpcaoRepository).toHaveBeenCalledWith(TENANT, perdido.id, {
      label: 'Não fechou',
    });

    ajustar(TIPOS_LISTA.STATUS, 'perdido', { label: 'Não fechou' });
    expect(categoriaDoStatus(listas, 'perdido')).toBe(CATEGORIAS_STATUS.PERDIDO);
  });

  it('opção de outra lista (ou de outro tenant) → 404', async () => {
    const whatsapp = opcao(TIPOS_LISTA.FONTE_LEAD, 'whatsapp');

    await expect(
      atualizarOpcao(TENANT, TIPOS_LISTA.STATUS, whatsapp.id, { label: 'X' }),
    ).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
    });
  });
});

describe('reordenarLista', () => {
  it('exige todas as opções da lista, uma vez cada', async () => {
    const ids = listas.motivo_perda.map((item) => item.id);

    await expect(
      reordenarLista(TENANT, TIPOS_LISTA.MOTIVO_PERDA, ids.slice(1)),
    ).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
    });

    await reordenarLista(TENANT, TIPOS_LISTA.MOTIVO_PERDA, [...ids].reverse());

    expect(reordenarOpcoes).toHaveBeenCalledWith(
      TENANT,
      TIPOS_LISTA.MOTIVO_PERDA,
      [...ids].reverse(),
    );
  });
});

describe('excluirOpcao', () => {
  it('opção em uso → 409 sugerindo desativar, sem excluir', async () => {
    const perdido = opcao(TIPOS_LISTA.STATUS, 'perdido');

    listas.status.push({ ...perdido, id: 'outro-perdido', key: 'desistiu', label: 'Desistiu' });
    contarUsos.mockResolvedValueOnce(new Map([['perdido', USOS_PERDIDO]]));

    await expect(excluirOpcao(TENANT, TIPOS_LISTA.STATUS, perdido.id)).rejects.toThrow(
      /desative em vez de excluir/,
    );

    expect(excluirOpcaoRepository).not.toHaveBeenCalled();
  });

  it('sem uso, exclui; a última opção de uma lista semeada não sai', async () => {
    const evento = opcao(TIPOS_LISTA.FONTE_LEAD, 'evento');

    excluirOpcaoRepository.mockResolvedValueOnce({ id: evento.id });

    await expect(excluirOpcao(TENANT, TIPOS_LISTA.FONTE_LEAD, evento.id)).resolves.toEqual({
      removido: true,
    });

    listas.fonte_lead = [evento];

    await expect(excluirOpcao(TENANT, TIPOS_LISTA.FONTE_LEAD, evento.id)).rejects.toThrow(
      /ao menos uma opção/,
    );
  });
});

// M3 (decisão do dono, 11/12): mexer nos status marca o funil como editado
// pelo usuário — o item "funil configurado" do guia. Sem pipeline, o padrão.
describe('marca de edição do funil (M3)', () => {
  it('criar, renomear, reordenar e excluir status marcam o pipeline padrão', async () => {
    const perdido = opcao(TIPOS_LISTA.STATUS, 'perdido');
    const ids = listas.status.map((item) => item.id);

    listas.status.push({ ...perdido, id: 'outro-perdido', key: 'desistiu', label: 'Desistiu' });

    await criarOpcao(TENANT, TIPOS_LISTA.STATUS, {
      label: 'Visita',
      category: CATEGORIAS_STATUS.ABERTO,
    });

    atualizarOpcaoRepository.mockResolvedValueOnce({ ...perdido, label: 'Não fechou' });
    await atualizarOpcao(TENANT, TIPOS_LISTA.STATUS, perdido.id, { label: 'Não fechou' });
    await reordenarLista(TENANT, TIPOS_LISTA.STATUS, [...ids, 'outro-perdido'].reverse());
    excluirOpcaoRepository.mockResolvedValueOnce({ id: 'outro-perdido' });
    await excluirOpcao(TENANT, TIPOS_LISTA.STATUS, 'outro-perdido');

    expect(marcarPipelineEditado.mock.calls).toEqual(
      Array(QUATRO_MUDANCAS).fill([TENANT, undefined]),
    );
  });

  it('outra lista não marca, e status recusado na validação também não', async () => {
    await criarOpcao(TENANT, TIPOS_LISTA.FONTE_LEAD, { label: 'Feira' });

    await expect(
      criarOpcao(TENANT, TIPOS_LISTA.STATUS, { label: 'Sem categoria' }),
    ).rejects.toThrow();

    expect(marcarPipelineEditado).not.toHaveBeenCalled();
  });
});

describe('resolverOpcoesDoLead', () => {
  it('opção que não existe na lista → 400 no campo', async () => {
    await expect(resolverOpcoesDoLead(listas, { status: 'inventado' })).rejects.toMatchObject({
      fields: { status: [expect.stringContaining('não é uma opção de Status')] },
    });
  });

  it('opção inativa: barrada em lead novo; aceita se o lead já tinha', async () => {
    ajustar(TIPOS_LISTA.FONTE_LEAD, 'evento', { ativo: false });

    await expect(resolverOpcoesDoLead(listas, { fonteLead: 'evento' })).rejects.toThrow(
      /desativada/,
    );

    const carregarAtual = vi.fn(async () => ({ fonte_lead: 'evento' }));

    await expect(
      resolverOpcoesDoLead(listas, { fonteLead: 'evento' }, carregarAtual),
    ).resolves.toBeTruthy();

    expect(carregarAtual).toHaveBeenCalledTimes(1);
  });

  it('opção ativa não lê o lead atual', async () => {
    const carregarAtual = vi.fn();

    await resolverOpcoesDoLead(listas, { status: 'novo', motivoPerda: 'preco' }, carregarAtual);
    expect(carregarAtual).not.toHaveBeenCalled();
  });

  it('tags: casa por key, nome ou slug; texto novo vira tag nova (sem duplicar)', async () => {
    listas.tag = [
      { id: 't1', kind: 'tag', key: 'vip', label: 'Cliente VIP', ativo: true, position: 0 },
    ];

    const { input, tagsNovas } = await resolverOpcoesDoLead(listas, {
      tags: ['cliente vip', 'VIP', 'Feira 2026', 'feira 2026', ' '],
    });

    expect(input.tags).toEqual(['vip', 'feira_2026']);
    expect(tagsNovas).toEqual([{ key: 'feira_2026', label: 'Feira 2026' }]);
  });

  it('tag desativada: barrada se o lead ainda não a tinha', async () => {
    listas.tag = [{ id: 't1', kind: 'tag', key: 'frio', label: 'Frio', ativo: false, position: 0 }];
    await expect(resolverOpcoesDoLead(listas, { tags: ['Frio'] })).rejects.toThrow(/desativada/);

    await expect(
      resolverOpcoesDoLead(listas, { tags: ['frio'] }, async () => ({ tags: ['frio'] })),
    ).resolves.toMatchObject({ input: { tags: ['frio'] } });
  });

  it('gravarTagsNovas cria no fim da lista de tags e invalida o schema', async () => {
    await gravarTagsNovas(TENANT, [{ key: 'feira_2026', label: 'Feira 2026' }]);

    expect(inserirOpcoes).toHaveBeenCalledWith(TENANT, TIPOS_LISTA.TAG, [
      { key: 'feira_2026', label: 'Feira 2026', position: POSICAO_FINAL },
    ]);

    expect(invalidarSchemaCampos).toHaveBeenCalled();

    vi.clearAllMocks();
    await gravarTagsNovas(TENANT, []);
    expect(inserirOpcoes).not.toHaveBeenCalled();
  });
});

describe('chaveUnica', () => {
  it('base livre fica; ocupada ganha o primeiro sufixo livre', () => {
    expect(chaveUnica('vip', new Set())).toBe('vip');
    expect(chaveUnica('vip', new Set(['vip', 'vip_2']))).toBe('vip_3');
  });
});
