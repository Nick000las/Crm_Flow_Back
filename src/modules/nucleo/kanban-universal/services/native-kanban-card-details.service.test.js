/* eslint-disable no-magic-numbers -- contagens, datas e status literais nos casos */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { HTTP_STATUS } from '#shared/constants/index.js';

import * as queries from '../adapters/kanban.repository.js';
import {
  montarNotificacoesAtualizacaoCard,
  montarNotificacoesCriacaoCard,
} from './kanban-notifications.service.js';
import {
  cardCreateOperation,
  cardDuplicateOperation,
  cardFollowOperation,
  cardLinkOperation,
  cardUpdateOperation,
} from './native-kanban-card-details.service.js';

vi.mock('../adapters/kanban.repository.js', () => ({
  updateCardLink: vi.fn(),
  insertLinkActivity: vi.fn(),
  insertCard: vi.fn(),
  updateCardDetails: vi.fn(),
  insertCardCopy: vi.fn(),
  insertCompletionActivity: vi.fn(),
  updateCard: vi.fn(),
}));

vi.mock('./kanban-notifications.service.js', () => ({
  montarNotificacoesAtualizacaoCard: vi.fn(() => ['atualizacao']),
  montarNotificacoesCriacaoCard: vi.fn(() => ['criacao']),
}));

const tx = {};
const UPDATED = '2026-01-01T00:00:00.000Z';
const CONFLITO = { statusCode: HTTP_STATUS.CONFLICT };
const recusar = (status) => () => {
  throw Object.assign(new Error(), { statusCode: status });
};

describe('detalhes do card', () => {
  let operation;

  beforeEach(() => {
    vi.clearAllMocks();

    operation = {
      requireCard: vi.fn(),
      requireBoard: vi.fn(),
      validColumn: vi.fn(),
      assignable: vi.fn(),
      validateDetails: vi.fn(),
      repeatCard: vi.fn(),
      notificar: vi.fn(),
      tx,
      tenantId: 'tenant',
      id: 'card',
      context: { userId: 'user', role: 'OPERADOR' },
      board: { id: 'board' },
      boards: [{ id: 'board' }],
      cards: [],
      allCards: [],
      card: {
        id: 'card',
        board_id: 'board',
        coluna_id: 'col',
        titulo: 'Atual',
        responsavel_id: 'resp',
        updated_at: new Date(UPDATED),
        dados_extras: {},
      },
    };
  });

  it.each([
    ['card.link', cardLinkOperation],
    ['card.follow', cardFollowOperation],
    ['card.duplicate', cardDuplicateOperation],
    ['card.update', cardUpdateOperation],
  ])('%s recusa card inexistente sem gravar', async (_, run) => {
    operation.requireCard.mockImplementation(recusar(HTTP_STATUS.NOT_FOUND));
    operation.data = {};

    await expect(run(operation)).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });

    for (const query of Object.values(queries)) {
      expect(query).not.toHaveBeenCalled();
    }
  });

  it('vínculo igual ao atual não grava nem registra atividade', async () => {
    operation.data = { entidadeTipo: null, entidadeId: null };

    await expect(cardLinkOperation(operation)).resolves.toMatchObject({ vinculo: null });
    expect(queries.updateCardLink).not.toHaveBeenCalled();
    expect(queries.insertLinkActivity).not.toHaveBeenCalled();
  });

  it('vincula registrando o tipo, sem o id do registro no histórico', async () => {
    operation.data = { entidadeTipo: 'lead', entidadeId: 'registro' };

    vi.mocked(queries.updateCardLink).mockResolvedValue([
      { id: 'card', tenant_id: 'tenant', entidade_tipo: 'lead', entidade_id: 'registro' },
    ]);

    const result = await cardLinkOperation(operation);

    expect(result).toEqual({ id: 'card', vinculo: { tipo: 'lead', id: 'registro' } });

    expect(queries.insertLinkActivity).toHaveBeenCalledWith(tx, {
      tenantId: 'tenant',
      boardId: 'board',
      cardId: 'card',
      actorId: 'user',
      action: 'card.link',
      details: { entidadeTipo: 'lead' },
    });
  });

  it('desvincula registrando o tipo anterior', async () => {
    Object.assign(operation.card, { entidade_tipo: 'lead', entidade_id: 'registro' });
    operation.data = {};
    vi.mocked(queries.updateCardLink).mockResolvedValue([{ id: 'card' }]);

    await cardLinkOperation(operation);

    expect(queries.insertLinkActivity.mock.calls[0][1]).toMatchObject({
      action: 'card.unlink',
      details: { entidadeTipo: 'lead' },
    });
  });

  it('cria no fim da coluna, descartando seguidores vindos do cliente', async () => {
    operation.id = 'board';
    operation.cards = [{ coluna_id: 'col' }, { coluna_id: 'outra' }];
    operation.data = { colunaId: 'col', titulo: 'Novo', dadosExtras: { seguidores: ['x'] } };
    vi.mocked(queries.insertCard).mockResolvedValue([{ id: 'novo', tenant_id: 'tenant' }]);

    await expect(cardCreateOperation(operation)).resolves.toEqual({ id: 'novo' });

    expect(queries.insertCard).toHaveBeenCalledWith(tx, {
      tenantId: 'tenant',
      boardId: 'board',
      columnId: 'col',
      title: 'Novo',
      assignee: null,
      details: {},
      order: 1,
    });

    expect(montarNotificacoesCriacaoCard).toHaveBeenCalledWith(
      expect.objectContaining({ actorId: 'user' }),
    );

    expect(operation.notificar).toHaveBeenCalledWith(['criacao']);
  });

  it.each(['validColumn', 'assignable', 'validateDetails'])(
    'não cria o card se %s recusar',
    async (regra) => {
      operation[regra].mockImplementation(recusar(HTTP_STATUS.CONFLICT));
      operation.data = { colunaId: 'col', titulo: 'Novo' };

      await expect(cardCreateOperation(operation)).rejects.toMatchObject(CONFLITO);
      expect(queries.insertCard).not.toHaveBeenCalled();
    },
  );

  it.each([
    [true, ['outro', 'user']],
    [false, ['outro']],
  ])('seguir=%s altera só o próprio usuário', async (seguindo, esperado) => {
    operation.card.dados_extras = { seguidores: seguindo ? ['outro'] : ['outro', 'user'], x: 1 };
    operation.data = { seguindo, userId: 'intruso' };
    vi.mocked(queries.updateCardDetails).mockResolvedValue([{ id: 'card' }]);

    await cardFollowOperation(operation);

    expect(queries.updateCardDetails).toHaveBeenCalledWith(tx, {
      details: { seguidores: esperado, x: 1 },
      tenantId: 'tenant',
      cardId: 'card',
    });
  });

  it('duplica zerando seguidores, prazo concluído e checklist', async () => {
    operation.card.dados_extras = {
      seguidores: ['u'],
      prazoConcluido: true,
      checklist: [{ texto: 'a', concluido: true }],
    };

    operation.data = { modelo: true };
    vi.mocked(queries.insertCardCopy).mockResolvedValue([{ id: 'copia' }]);

    await cardDuplicateOperation(operation);

    expect(queries.insertCardCopy.mock.calls[0][1]).toMatchObject({
      tenantId: 'tenant',
      details: {
        modelo: true,
        seguidores: [],
        prazoConcluido: false,
        checklist: [{ texto: 'a', concluido: false }],
      },
    });
  });

  it('recusa atualização com versão antiga', async () => {
    operation.data = { expectedUpdatedAt: '2025-01-01T00:00:00.000Z' };

    await expect(cardUpdateOperation(operation)).rejects.toMatchObject(CONFLITO);
    expect(queries.updateCard).not.toHaveBeenCalled();
  });

  it.each([
    [['real'], ['real']],
    [undefined, undefined],
  ])('a edição não altera os seguidores (%j)', async (atuais, esperado) => {
    operation.card.dados_extras = atuais ? { seguidores: atuais } : {};
    operation.data = { dadosExtras: { seguidores: ['intruso'] } };
    vi.mocked(queries.updateCard).mockResolvedValue([{ id: 'card' }]);

    await cardUpdateOperation(operation);

    expect(queries.updateCard.mock.calls[0][1].details.seguidores).toEqual(esperado);
  });

  it('mantém título e responsável omitidos e permite remover o responsável', async () => {
    vi.mocked(queries.updateCard).mockResolvedValue([{ id: 'card' }]);
    operation.data = {};
    await cardUpdateOperation(operation);
    operation.data = { responsavelId: null };
    await cardUpdateOperation(operation);

    expect(queries.updateCard.mock.calls.map(([, args]) => [args.title, args.assignee])).toEqual([
      ['Atual', 'resp'],
      ['Atual', null],
    ]);

    expect(montarNotificacoesAtualizacaoCard).toHaveBeenCalledTimes(2);
  });

  it('registra a conclusão uma vez, quando o prazo passa a concluído', async () => {
    vi.mocked(queries.updateCard).mockResolvedValue([{ id: 'card' }]);
    operation.data = { dadosExtras: { prazoConcluido: true } };

    await cardUpdateOperation(operation);
    operation.card.dados_extras = { prazoConcluido: true };
    await cardUpdateOperation(operation);

    expect(queries.insertCompletionActivity).toHaveBeenCalledTimes(1);
  });

  it('não conclui card bloqueado', async () => {
    operation.data = { dadosExtras: { prazoConcluido: true, bloqueio: 'aguardando' } };

    await expect(cardUpdateOperation(operation)).rejects.toMatchObject(CONFLITO);
    expect(queries.insertCompletionActivity).not.toHaveBeenCalled();
    expect(queries.updateCard).not.toHaveBeenCalled();
  });
});
