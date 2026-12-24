import { beforeEach, describe, expect, it, vi } from 'vitest';

import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { buscarDadosDaSala, buscarUsuarioDaConexao } from '../adapters/realtime.repository.js';
import { autenticarConexao, autorizarSala } from './realtime.service.js';

vi.mock('../adapters/realtime.repository.js', () => ({
  buscarDadosDaSala: vi.fn(),
  buscarUsuarioDaConexao: vi.fn(),
  listarDestinatarios: vi.fn(),
}));

vi.mock('../adapters/board-members.repository.js', () => ({
  buscarUsuariosAtivos: vi.fn(),
  gravarParticipantes: vi.fn(),
  listarParticipantes: vi.fn(),
}));

const context = { tenantId: 'tenant', userId: 'user', role: 'OPERADOR' };
const NAO_ENCONTRADO = {
  statusCode: HTTP_STATUS.NOT_FOUND,
  code: ERROR_CODES.RESOURCE_NOT_FOUND,
};
const sala = (extra = {}) => ({
  boards: [{ id: 'board' }],
  participants: [{ id: 'user', ativo: true }],
  cards: [],
  ...extra,
});

describe('autorização do tempo real', () => {
  beforeEach(() => vi.resetAllMocks());

  it('usa o papel atual do banco, não o do token', async () => {
    vi.mocked(buscarUsuarioDaConexao).mockResolvedValue({ role: 'OPERADOR' });

    await expect(autenticarConexao({ ...context, role: 'DONO' })).resolves.toEqual(context);
  });

  it('nega usuário inativo ou sem o módulo', async () => {
    vi.mocked(buscarUsuarioDaConexao).mockResolvedValue(undefined);

    await expect(autenticarConexao(context)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: ERROR_CODES.FORBIDDEN,
    });
  });

  it('autoriza participante, buscando a sala com o contexto do tenant', async () => {
    vi.mocked(buscarDadosDaSala).mockResolvedValue(sala());

    await expect(autorizarSala(context, 'board')).resolves.toBeUndefined();
    expect(buscarDadosDaSala).toHaveBeenCalledWith(context, 'board', undefined);
  });

  it('o leitor pode acompanhar a sala', async () => {
    vi.mocked(buscarDadosDaSala).mockResolvedValue(
      sala({ participants: [{ id: 'user', ativo: true, permissao: 'leitor' }] }),
    );

    await expect(autorizarSala(context, 'board')).resolves.toBeUndefined();
  });

  it.each([
    ['quadro de outro tenant', { boards: [] }, { ...context, role: 'DONO' }, undefined],
    ['operador fora da equipe', { participants: [] }, context, undefined],
    ['participante inativo', { participants: [{ id: 'user', ativo: false }] }, context, undefined],
    ['card fora do quadro', {}, context, 'card'],
  ])('responde 404 para %s', async (_, extra, ctx, cardId) => {
    vi.mocked(buscarDadosDaSala).mockResolvedValue(sala(extra));

    await expect(autorizarSala(ctx, 'board', cardId)).rejects.toMatchObject(NAO_ENCONTRADO);
  });
});
