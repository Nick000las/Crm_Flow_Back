/* eslint-disable no-magic-numbers -- valores literais nos casos */
/**
 * @file Testes da tela do dono para o link público (S3-B01), com os repositories simulados e a
 * cifra real (chave de teste).
 */
import { Buffer } from 'node:buffer';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { ERROR_CODES } from '#shared/http/error-codes.js';

import * as links from '../adapters/agenda-links.repository.js';
import { buscarRecurso } from '../adapters/agenda-recursos.repository.js';
import {
  desligarLinkDeAgendamento,
  ligarLinkDeAgendamento,
  listarLinksDeAgendamento,
  revogarLinkDeAgendamento,
} from './links-de-agendamento.service.js';
import { cifrarTokenDoLink, hashDoTokenDoLink } from './token-do-link.js';

vi.mock('../adapters/agenda-links.repository.js', () => ({
  buscarLink: vi.fn(),
  ligarOuCriarLink: vi.fn(),
  listarLinksVigentes: vi.fn(),
  mudarLigado: vi.fn(),
  revogarLinkVigente: vi.fn(),
}));

vi.mock('../adapters/agenda-recursos.repository.js', () => ({ buscarRecurso: vi.fn() }));

const TOKEN = 'a'.repeat(43);
let linha;

beforeAll(() => {
  vi.stubEnv('AGENDA_LINK_TOKEN_KEY', Buffer.alloc(32, 7).toString('base64'));
  vi.stubEnv('FRONTEND_URL', 'https://app.exemplo.com/');
});

afterAll(() => {
  vi.unstubAllEnvs();
});

beforeEach(() => {
  vi.resetAllMocks();

  linha = {
    id: 'l-1',
    escopo: 'empresa',
    recurso_id: null,
    ligado: true,
    token_cifrado: cifrarTokenDoLink(TOKEN),
  };

  links.buscarLink.mockResolvedValue(linha);
  links.ligarOuCriarLink.mockResolvedValue({ id: 'l-1', criado: true });
});

describe('listarLinksDeAgendamento', () => {
  it('decifra o endereço e não devolve o token cifrado', async () => {
    links.listarLinksVigentes.mockResolvedValue([linha]);

    const { itens } = await listarLinksDeAgendamento('t-1');

    expect(itens[0].url).toBe(`https://app.exemplo.com/agendar/${TOKEN}`);
    expect(itens[0].recurso).toBeNull();
    expect(itens[0]).not.toHaveProperty('token_cifrado');
  });
});

describe('ligarLinkDeAgendamento', () => {
  it('grava só o hash e a cópia cifrada de um token novo', async () => {
    const { criado } = await ligarLinkDeAgendamento('t-1', { escopo: 'empresa' }, 'u-1');
    const [, gravado] = links.ligarOuCriarLink.mock.calls[0];

    expect(criado).toBe(true);
    expect(gravado).toMatchObject({ escopo: 'empresa', recursoId: null, usuarioId: 'u-1' });
    expect(gravado.tokenHash).toHaveLength(hashDoTokenDoLink(TOKEN).length);
    expect(gravado).not.toHaveProperty('token');
    expect(buscarRecurso).not.toHaveBeenCalled();
  });

  it.each([
    ['empresa com recurso', 'empresa', null],
    ['unidade inexistente', 'unidade', null],
    ['recurso de outro tipo', 'unidade', { id: 'r-1', tipo: 'sala', ativo: true }],
    ['recurso inativo', 'profissional', { id: 'r-1', tipo: 'profissional', ativo: false }],
  ])('%s → erro de validação no recursoId, nada gravado', async (_, escopo, recurso) => {
    buscarRecurso.mockResolvedValue(recurso);

    await expect(
      ligarLinkDeAgendamento('t-1', { escopo, recursoId: 'r-1' }, null),
    ).rejects.toMatchObject({
      code: ERROR_CODES.VALIDATION_ERROR,
      fields: { recursoId: expect.any(Array) },
    });

    expect(links.ligarOuCriarLink).not.toHaveBeenCalled();
  });
});

describe('desligar e revogar', () => {
  it('desliga sem revogar', async () => {
    links.mudarLigado.mockResolvedValue(true);

    await desligarLinkDeAgendamento('t-1', 'l-1');

    expect(links.mudarLigado).toHaveBeenCalledWith('t-1', 'l-1', false);
    expect(links.revogarLinkVigente).not.toHaveBeenCalled();
  });

  it('link inexistente (ou de outro tenant) → 404 nos dois', async () => {
    links.mudarLigado.mockResolvedValue(false);
    links.revogarLinkVigente.mockResolvedValue(false);

    for (const chamada of [
      desligarLinkDeAgendamento('t-1', 'x'),
      revogarLinkDeAgendamento('t-1', 'x', null),
    ]) {
      await expect(chamada).rejects.toMatchObject({ code: ERROR_CODES.RESOURCE_NOT_FOUND });
    }
  });

  it('revoga com o autor', async () => {
    links.revogarLinkVigente.mockResolvedValue(true);

    await expect(revogarLinkDeAgendamento('t-1', 'l-1', 'u-1')).resolves.toEqual({
      id: 'l-1',
      revogado: true,
    });

    expect(links.revogarLinkVigente).toHaveBeenCalledWith('t-1', 'l-1', 'u-1');
  });
});
