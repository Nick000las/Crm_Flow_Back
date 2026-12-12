/**
 * @file Testes de rota das etiquetas de conversa (S2-A07): papel (só o DONO gerencia o catálogo;
 * DONO e OPERADOR etiquetam; MASTER só lê; BOT nunca), validação (cor fora da paleta, nome vazio,
 * ids) e delegação ao service.
 */
import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { registerErrorHandlers } from '#core/errors/error-handler.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { LIMITES_DAS_ETIQUETAS } from '../constants.js';
import { registrarEtiquetas } from '../registro.js';
import {
  criarEtiquetaDoCatalogo,
  editarEtiquetaDoCatalogo,
  etiquetarConversa,
  listarCatalogoDeEtiquetas,
  tirarEtiquetaDaConversa,
} from '../services/etiquetas.service.js';

vi.mock('#core/tenant/feature-flags.js', () => ({
  exigirFeature: vi.fn(() => async () => {}),
}));

vi.mock('../services/etiquetas.service.js', () => ({
  criarEtiquetaDoCatalogo: vi.fn(),
  editarEtiquetaDoCatalogo: vi.fn(),
  etiquetarConversa: vi.fn(),
  listarCatalogoDeEtiquetas: vi.fn(),
  tirarEtiquetaDaConversa: vi.fn(),
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const USUARIO = '00000000-0000-4000-8000-0000000000a1';
const CONVERSA = '00000000-0000-4000-8000-0000000000c1';
const ETIQUETA = '00000000-0000-4000-8000-0000000000d1';
const URL_CATALOGO = '/atendimento/etiquetas';
const URL_ETIQUETA = `${URL_CATALOGO}/${ETIQUETA}`;
const URL_VINCULO = `/atendimento/conversas/${CONVERSA}/etiquetas/${ETIQUETA}`;

let app;

/** @param {string} papel @param {object} extra */
const pedir = (papel, extra) => app.inject({ headers: { 'x-papel': papel }, ...extra });

beforeEach(async () => {
  vi.clearAllMocks();

  listarCatalogoDeEtiquetas.mockResolvedValue({
    itens: [],
    limite: LIMITES_DAS_ETIQUETAS.POR_TENANT,
  });

  criarEtiquetaDoCatalogo.mockResolvedValue({ id: ETIQUETA });
  editarEtiquetaDoCatalogo.mockResolvedValue({ id: ETIQUETA });

  etiquetarConversa.mockResolvedValue({
    conversaId: CONVERSA,
    etiquetaId: ETIQUETA,
    alterou: true,
  });

  tirarEtiquetaDaConversa.mockResolvedValue({
    conversaId: CONVERSA,
    etiquetaId: ETIQUETA,
    alterou: true,
  });

  if (app) {
    await app.close();
  }

  app = Fastify();
  app.decorateRequest('tenantContext', null);

  app.addHook('onRequest', async (req) => {
    req.tenantContext = {
      tenantId: TENANT,
      userId: USUARIO,
      role: req.headers['x-papel'] ?? 'OPERADOR',
    };
  });

  registerErrorHandlers(app);
  registrarEtiquetas(app);
  await app.ready();
});

describe('papel', () => {
  it.each(['MASTER', 'DONO', 'OPERADOR'])('%s lê o catálogo', async (papel) => {
    const resposta = await pedir(papel, { method: 'GET', url: URL_CATALOGO });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
  });

  it.each(['OPERADOR', 'MASTER', 'BOT'])('%s não gerencia o catálogo (403)', async (papel) => {
    const criar = await pedir(papel, {
      method: 'POST',
      url: URL_CATALOGO,
      payload: { nome: 'Reclamação' },
    });
    const editar = await pedir(papel, {
      method: 'PATCH',
      url: URL_ETIQUETA,
      payload: { ativa: false },
    });

    expect(criar.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(editar.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(criarEtiquetaDoCatalogo).not.toHaveBeenCalled();
    expect(editarEtiquetaDoCatalogo).not.toHaveBeenCalled();
  });

  it('o DONO cria (201) e edita o catálogo', async () => {
    const criar = await pedir('DONO', {
      method: 'POST',
      url: URL_CATALOGO,
      payload: { nome: ' Reclamação ', cor: 'vermelho' },
    });
    const editar = await pedir('DONO', {
      method: 'PATCH',
      url: URL_ETIQUETA,
      payload: { nome: 'Elogio', ativa: false },
    });

    expect(criar.statusCode).toBe(HTTP_STATUS.CREATED);

    expect(criarEtiquetaDoCatalogo).toHaveBeenCalledWith(
      expect.objectContaining({ role: 'DONO' }),
      { nome: 'Reclamação', cor: 'vermelho' },
    );

    expect(editar.statusCode).toBe(HTTP_STATUS.OK);

    expect(editarEtiquetaDoCatalogo).toHaveBeenCalledWith(expect.any(Object), ETIQUETA, {
      nome: 'Elogio',
      ativa: false,
    });
  });

  it.each(['DONO', 'OPERADOR'])('%s etiqueta e tira a etiqueta da conversa', async (papel) => {
    const por = await pedir(papel, { method: 'PUT', url: URL_VINCULO });
    const tirar = await pedir(papel, { method: 'DELETE', url: URL_VINCULO });

    expect(por.statusCode).toBe(HTTP_STATUS.OK);
    expect(tirar.statusCode).toBe(HTTP_STATUS.OK);
    expect(etiquetarConversa).toHaveBeenCalledWith(expect.any(Object), CONVERSA, ETIQUETA);
    expect(tirarEtiquetaDaConversa).toHaveBeenCalledWith(expect.any(Object), CONVERSA, ETIQUETA);
  });

  it.each(['MASTER', 'BOT'])('%s não etiqueta (403)', async (papel) => {
    const por = await pedir(papel, { method: 'PUT', url: URL_VINCULO });
    const tirar = await pedir(papel, { method: 'DELETE', url: URL_VINCULO });

    expect(por.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(tirar.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(etiquetarConversa).not.toHaveBeenCalled();
    expect(tirarEtiquetaDaConversa).not.toHaveBeenCalled();
  });
});

describe('validação', () => {
  it.each([
    ['nome vazio', { nome: '   ' }],
    ['nome grande demais', { nome: 'x'.repeat(LIMITES_DAS_ETIQUETAS.NOME_MAXIMO + 1) }],
    ['cor fora da paleta', { nome: 'Ok', cor: '#ff0000' }],
    ['campo a mais', { nome: 'Ok', ativa: true }],
  ])('POST recusa %s (400)', async (_caso, payload) => {
    const resposta = await pedir('DONO', { method: 'POST', url: URL_CATALOGO, payload });

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(criarEtiquetaDoCatalogo).not.toHaveBeenCalled();
  });

  it('PATCH sem nenhum campo é 400, e id inválido também', async () => {
    const vazio = await pedir('DONO', { method: 'PATCH', url: URL_ETIQUETA, payload: {} });
    const id = await pedir('DONO', {
      method: 'PATCH',
      url: `${URL_CATALOGO}/nao-e-uuid`,
      payload: { ativa: true },
    });

    expect(vazio.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(id.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(editarEtiquetaDoCatalogo).not.toHaveBeenCalled();
  });

  it('o vínculo recusa id de conversa ou de etiqueta que não é uuid', async () => {
    const resposta = await pedir('DONO', {
      method: 'PUT',
      url: `/atendimento/conversas/abc/etiquetas/${ETIQUETA}`,
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(etiquetarConversa).not.toHaveBeenCalled();
  });

  it('?incluirDesativadas=true chega ao service como boolean', async () => {
    await pedir('DONO', { method: 'GET', url: `${URL_CATALOGO}?incluirDesativadas=true` });

    expect(listarCatalogoDeEtiquetas).toHaveBeenCalledWith(expect.any(Object), {
      incluirDesativadas: true,
    });
  });
});
