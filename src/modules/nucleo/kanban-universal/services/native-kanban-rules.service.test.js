/* eslint-disable no-magic-numbers -- contagens, datas e status literais nos casos */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { HTTP_STATUS } from '#shared/constants/index.js';

import * as queries from '../adapters/kanban.repository.js';
import { listarParticipantes, salvarParticipantes } from './board-members.service.js';
import { createNativeKanbanRules } from './native-kanban-rules.service.js';

vi.mock('../adapters/kanban.repository.js', () => ({
  findAvailableLead: vi.fn(),
  countActiveColumnCards: vi.fn(),
  insertRecurringCard: vi.fn(),
  updateCardPosition: vi.fn(),
}));

vi.mock('./board-members.service.js', () => ({
  listarParticipantes: vi.fn(),
  salvarParticipantes: vi.fn(),
}));

const tx = {};
const LEAD = '11111111-1111-4111-8111-111111111111';
const CONFLITO = { statusCode: HTTP_STATUS.CONFLICT };
const NAO_ENCONTRADO = { statusCode: HTTP_STATUS.NOT_FOUND };

describe('regras do Kanban nativo', () => {
  const build = (extra = {}) =>
    createNativeKanbanRules({
      tenantId: 'tenant',
      data: {},
      context: { userId: 'autor', role: 'OPERADOR' },
      tx,
      resourceBoardId: 'board',
      columns: [{ id: 'col', board_id: 'board' }],
      allCards: [],
      ...extra,
    });

  beforeEach(() => {
    vi.resetAllMocks();

    vi.mocked(listarParticipantes).mockResolvedValue([
      { id: 'ativo', ativo: true },
      { id: 'inativo', ativo: false },
    ]);
  });

  it.each(['requireBoard', 'requireColumn', 'requireCard'])(
    '%s responde 404 sem o recurso',
    (guarda) => {
      expect(() => build()[guarda]()).toThrow(expect.objectContaining(NAO_ENCONTRADO));
    },
  );

  it('recusa coluna de outro quadro', () => {
    expect(() => build().validColumn('col', 'outro')).toThrow(expect.objectContaining(CONFLITO));
  });

  it('o autor entra na equipe como editor, mesmo pedindo leitor', async () => {
    await build().saveTeamWithActor(
      'board',
      ['u2'],
      [
        { id: 'autor', permissao: 'leitor' },
        { id: 'u2', permissao: 'leitor' },
      ],
    );

    expect(salvarParticipantes).toHaveBeenCalledWith(
      tx,
      'tenant',
      'board',
      ['u2', 'autor'],
      [
        { id: 'u2', permissao: 'leitor' },
        { id: 'autor', permissao: 'editor' },
      ],
    );
  });

  it.each(['inativo', 'estranho'])('não atribui a participante %s', async (responsavelId) => {
    await expect(build({ data: { responsavelId } }).assignable()).rejects.toMatchObject(CONFLITO);
    expect(listarParticipantes).toHaveBeenCalledWith(tx, 'tenant', 'board');
  });

  it('atribui a participante ativo e não consulta a equipe sem responsável', async () => {
    await build().assignable();
    expect(listarParticipantes).not.toHaveBeenCalled();
    await expect(build({ data: { responsavelId: 'ativo' } }).assignable()).resolves.toBeUndefined();
  });

  it('recusa dependência fora do quadro', async () => {
    await expect(build().validateDetails({ dependencias: ['z'] }, 'board')).rejects.toMatchObject(
      CONFLITO,
    );
  });

  it('lembrete exige responsável', async () => {
    const details = { proximaAcao: { lembrar: true } };

    await expect(build().validateDetails(details, 'board')).rejects.toMatchObject(CONFLITO);
  });

  it('quem resolve o bloqueio precisa participar; o antigo que saiu é limpo', async () => {
    await expect(
      build().validateDetails({ bloqueioResponsavelId: 'estranho' }, 'board'),
    ).rejects.toMatchObject(CONFLITO);

    const details = { bloqueioResponsavelId: 'estranho' };

    await build().validateDetails(details, 'board', { bloqueioResponsavelId: 'estranho' });
    expect(details.bloqueioResponsavelId).toBeNull();
  });

  it.each([[{ colunaId: 'alheia' }], [{ colunaId: 'col', responsavelId: 'estranho' }]])(
    'recusa automação nova inválida %j',
    async (rule) => {
      await expect(build().validateDetails({ automacoes: [rule] }, 'board')).rejects.toMatchObject(
        CONFLITO,
      );
    },
  );

  it('automação antiga perde a etapa removida e o responsável que saiu', async () => {
    const antigas = [{ colunaId: 'removida' }, { colunaId: 'col', responsavelId: 'saiu' }];
    const details = { automacoes: antigas.map((rule) => ({ ...rule })) };

    await build().validateDetails(details, 'board', { automacoes: antigas });

    expect(details.automacoes).toEqual([{ colunaId: 'col', responsavelId: null }]);
  });

  it('não consulta lead com id malformado', async () => {
    await expect(build().validateDetails({ leadId: 'abc' }, 'board')).rejects.toMatchObject(
      CONFLITO,
    );

    expect(queries.findAvailableLead).not.toHaveBeenCalled();
  });

  it('recusa lead indisponível na empresa, consultando com o tenant', async () => {
    vi.mocked(queries.findAvailableLead).mockResolvedValue([]);

    await expect(build().validateDetails({ leadId: LEAD }, 'board')).rejects.toMatchObject(
      CONFLITO,
    );

    expect(queries.findAvailableLead).toHaveBeenCalledWith(tx, {
      tenantId: 'tenant',
      leadId: LEAD,
    });
  });

  it('não revalida o lead já vinculado', async () => {
    await build().validateDetails({ leadId: LEAD }, 'board', { leadId: LEAD });
    expect(queries.findAvailableLead).not.toHaveBeenCalled();
  });

  it('valida o responsável da regra de coluna', async () => {
    await expect(
      build().validateColumnRules({ automacao: { responsavelId: 'inativo' } }, 'board'),
    ).rejects.toMatchObject(CONFLITO);

    await expect(
      build().validateColumnRules({ automacao: { responsavelId: 'ativo' } }, 'board'),
    ).resolves.toBeUndefined();
  });

  it('cria a próxima ocorrência limpa ao concluir card recorrente', async () => {
    vi.mocked(queries.countActiveColumnCards).mockResolvedValue([{ total: 4 }]);

    await build().repeatCard(
      {
        prazoConcluido: true,
        recorrencia: 'semanal',
        prazo: '2026-03-01',
        bloqueio: 'x',
        dependencias: ['d'],
        seguidores: ['s'],
        checklist: [{ concluido: true }],
      },
      { board_id: 'board', coluna_id: 'col', dados_extras: {} },
      'Título',
      'resp',
    );

    expect(queries.insertRecurringCard.mock.calls[0][1]).toMatchObject({
      tenantId: 'tenant',
      boardId: 'board',
      order: 4,
      details: {
        prazo: '2026-03-08',
        prazoConcluido: false,
        bloqueio: '',
        dependencias: [],
        seguidores: [],
        checklist: [{ concluido: false }],
      },
    });
  });

  it.each([
    [{ recorrencia: 'nenhuma' }, {}],
    [{ prazo: undefined }, {}],
    [{ modelo: true }, {}],
    [{}, { prazoConcluido: true }],
  ])('não repete com %j (antes: %j)', async (details, dados_extras) => {
    await build().repeatCard(
      { prazoConcluido: true, recorrencia: 'diaria', prazo: '2026-03-01', ...details },
      { dados_extras },
    );

    expect(queries.insertRecurringCard).not.toHaveBeenCalled();
  });

  it('reordena gravando posição, coluna e tenant', async () => {
    await build().reorder([{ id: 'a' }, { id: 'b' }], 'col');

    expect(queries.updateCardPosition.mock.calls.map(([, args]) => args)).toEqual([
      { order: 0, columnId: 'col', tenantId: 'tenant', cardId: 'a' },
      { order: 1, columnId: 'col', tenantId: 'tenant', cardId: 'b' },
    ]);
  });
});
