import { beforeEach, describe, expect, it, vi } from 'vitest';

import { criarNotificacoes } from '#core/notificacoes/notificacoes.js';

import { NOTIFICACOES_KANBAN } from '../constants.js';
import {
  enviarNotificacoesKanban,
  montarNotificacoesAtualizacaoCard,
  montarNotificacoesComentario,
  montarNotificacoesCriacaoCard,
  montarNotificacoesLembretes,
  montarNotificacoesMovimentacaoCard,
} from './kanban-notifications.service.js';

vi.mock('#core/notificacoes/notificacoes.js', () => ({
  criarNotificacoes: vi.fn(),
}));

const TENANT = 'tenant-1';
const BOARD = { id: 'board-1', nome: 'Operações' };
const DUAS_NOTIFICACOES = 2;

describe('kanban-notifications.service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(criarNotificacoes).mockResolvedValue(1);
  });

  it('notifica responsável na criação apenas quando diferente do autor', () => {
    expect(
      montarNotificacoesCriacaoCard({
        board: BOARD,
        card: { id: 'c1', boardId: 'board-1', titulo: 'Revisar briefing', responsavelId: 'u-1' },
        actorId: 'u-1',
      }),
    ).toEqual([]);

    expect(
      montarNotificacoesCriacaoCard({
        board: BOARD,
        card: { id: 'c1', boardId: 'board-1', titulo: 'Revisar briefing', responsavelId: 'u-2' },
        actorId: 'u-1',
      }),
    ).toEqual([
      expect.objectContaining({
        usuarioId: 'u-2',
        modulo: NOTIFICACOES_KANBAN.MODULO,
        tipo: NOTIFICACOES_KANBAN.CARD_ATRIBUIDO,
        titulo: 'Card atribuído a você',
        corpo: '"Revisar briefing" em Operações',
        dados: { boardId: 'board-1', cardId: 'c1' },
      }),
    ]);
  });

  it('notifica reatribuição e bloqueio (incluindo quem resolve o bloqueio e seguidores)', () => {
    const itens = montarNotificacoesAtualizacaoCard({
      board: BOARD,
      anterior: {
        responsavel_id: 'u-1',
        dados_extras: { bloqueio: '', seguidores: ['u-3', 'u-4'] },
      },
      atual: {
        id: 'c1',
        boardId: 'board-1',
        titulo: 'Subir campanha',
        responsavelId: 'u-2',
        dadosExtras: {
          bloqueio: 'Aguardando aprovação do cliente',
          bloqueioResponsavelId: 'u-5',
          seguidores: ['u-3', 'u-4'],
        },
        updatedAt: new Date('2026-12-01T12:00:00.000Z'),
      },
      actorId: 'u-3',
    });

    const atribuicao = itens.filter((item) => item.tipo === NOTIFICACOES_KANBAN.CARD_ATRIBUIDO);
    const bloqueios = itens.filter((item) => item.tipo === NOTIFICACOES_KANBAN.CARD_BLOQUEADO);

    expect(atribuicao.map((item) => item.usuarioId)).toEqual(['u-2']);
    expect(bloqueios.map((item) => item.usuarioId)).toEqual(['u-2', 'u-5', 'u-4']);
    expect(bloqueios[0].corpo).toContain('Aguardando aprovação do cliente');
  });

  it('notifica movimentação de coluna e não duplica quando automação atribui novo responsável', () => {
    const itens = montarNotificacoesMovimentacaoCard({
      board: BOARD,
      anterior: {
        coluna_id: 'col-1',
        responsavel_id: 'u-1',
        dados_extras: { seguidores: ['u-2', 'u-3'] },
      },
      atual: {
        id: 'c1',
        boardId: 'board-1',
        colunaId: 'col-2',
        titulo: 'Entregar arte',
        responsavelId: 'u-2',
        dadosExtras: { seguidores: ['u-2', 'u-3'] },
        updatedAt: new Date('2026-12-01T12:00:00.000Z'),
      },
      colunaDestino: { id: 'col-2', nome: 'Em revisão' },
      actorId: 'u-1',
    });

    expect(itens).toHaveLength(DUAS_NOTIFICACOES);

    expect(itens[0]).toMatchObject({
      usuarioId: 'u-2',
      tipo: NOTIFICACOES_KANBAN.CARD_ATRIBUIDO,
    });

    expect(itens[1]).toMatchObject({
      usuarioId: 'u-3',
      tipo: NOTIFICACOES_KANBAN.CARD_MOVIDO,
      corpo: '"Entregar arte" foi para "Em revisão" (Operações)',
    });
  });

  it('ignora reordenação dentro da mesma coluna', () => {
    expect(
      montarNotificacoesMovimentacaoCard({
        board: BOARD,
        anterior: { coluna_id: 'col-1', responsavel_id: 'u-2' },
        atual: {
          id: 'c1',
          boardId: 'board-1',
          colunaId: 'col-1',
          titulo: 'Card',
          responsavelId: 'u-2',
        },
        colunaDestino: { id: 'col-1', nome: 'A fazer' },
        actorId: 'u-1',
      }),
    ).toEqual([]);
  });

  it('separa menções e comentários sem duplicar destinatários nem notificar o autor', () => {
    const itens = montarNotificacoesComentario({
      board: BOARD,
      card: {
        id: 'c1',
        board_id: 'board-1',
        titulo: 'Ajustar copy',
        responsavel_id: 'u-2',
        dados_extras: { seguidores: ['u-3', 'u-1'] },
      },
      comment: { id: 'cm-1' },
      mencionados: ['u-2', 'u-4', 'u-1'],
      actorId: 'u-1',
    });

    expect(itens).toEqual([
      expect.objectContaining({
        usuarioId: 'u-2',
        tipo: NOTIFICACOES_KANBAN.MENCAO,
        chaveDedup: `${NOTIFICACOES_KANBAN.MENCAO}:cm-1`,
      }),
      expect.objectContaining({
        usuarioId: 'u-4',
        tipo: NOTIFICACOES_KANBAN.MENCAO,
        chaveDedup: `${NOTIFICACOES_KANBAN.MENCAO}:cm-1`,
      }),
      expect.objectContaining({
        usuarioId: 'u-3',
        tipo: NOTIFICACOES_KANBAN.COMENTARIO,
        chaveDedup: `${NOTIFICACOES_KANBAN.COMENTARIO}:cm-1`,
      }),
    ]);
  });

  it('monta lembretes de prazo hoje e próxima ação pendente para o sino', () => {
    const itens = montarNotificacoesLembretes([
      {
        kind: 'due',
        card_id: 'c1',
        board_id: 'b1',
        usuario_id: 'u1',
        card_titulo: 'Fechar relatório',
        board_nome: 'Financeiro',
        data_ref: '2026-12-05',
      },
      {
        kind: 'next_action',
        card_id: 'c2',
        board_id: 'b1',
        usuario_id: 'u1',
        card_titulo: 'Onboarding cliente',
        board_nome: 'Operações',
        data_ref: '2026-12-05',
        acao_titulo: 'Ligar para confirmar acesso',
      },
    ]);

    expect(itens).toEqual([
      expect.objectContaining({
        usuarioId: 'u1',
        tipo: NOTIFICACOES_KANBAN.PRAZO_HOJE,
        titulo: 'Card com prazo hoje',
        corpo: '"Fechar relatório" vence hoje (Financeiro)',
      }),
      expect.objectContaining({
        usuarioId: 'u1',
        tipo: NOTIFICACOES_KANBAN.PROXIMA_ACAO,
        titulo: 'Próxima ação pendente',
        corpo: 'Ligar para confirmar acesso — "Onboarding cliente" (Operações)',
      }),
    ]);
  });

  it('engole falhas ao gravar notificações sem quebrar a operação principal', async () => {
    vi.mocked(criarNotificacoes).mockRejectedValueOnce(new Error('db offline'));

    await expect(
      enviarNotificacoesKanban(TENANT, [
        {
          usuarioId: 'u-2',
          modulo: 'kanban',
          tipo: NOTIFICACOES_KANBAN.CARD_ATRIBUIDO,
          titulo: 'Card atribuído a você',
          chaveDedup: 'k1',
        },
      ]),
    ).resolves.toBe(0);
  });
});
