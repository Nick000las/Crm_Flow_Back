/**
 * @file Testes de rota do vínculo manual (S1-E06): papel, flag, validação e delegação ao service.
 */
import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { registerErrorHandlers } from '#core/errors/error-handler.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { registrarInbox } from '../registro.js';
import { buscarPessoasDaConversa, vincularPessoaAConversa } from '../services/vinculo.service.js';

vi.mock('#core/tenant/feature-flags.js', () => ({
  exigirFeature: vi.fn(() => async () => {}),
}));

vi.mock('../services/vinculo.service.js', () => ({
  buscarPessoasDaConversa: vi.fn(),
  vincularPessoaAConversa: vi.fn(),
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const USUARIO = '00000000-0000-4000-8000-0000000000a1';
const CONVERSA = '00000000-0000-4000-8000-0000000000c1';
const PESSOA = '00000000-0000-4000-8000-0000000000e1';
const LIMITE_DE_TESTE = 5;
const URL_BUSCA = `/atendimento/conversas/${CONVERSA}/pessoas-para-vinculo`;
const URL_VINCULO = `/atendimento/conversas/${CONVERSA}/pessoa`;

let app;

beforeEach(async () => {
  vi.clearAllMocks();
  buscarPessoasDaConversa.mockResolvedValue({ itens: [] });

  vincularPessoaAConversa.mockResolvedValue({
    conversaId: CONVERSA,
    pessoaId: PESSOA,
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
  registrarInbox(app);
  await app.ready();
});

describe('papel', () => {
  it('MASTER só lê (S1-E05): busca sim, vínculo 403 sem chamar o service', async () => {
    const busca = await app.inject({
      method: 'GET',
      url: `${URL_BUSCA}?busca=Ana`,
      headers: { 'x-papel': 'MASTER' },
    });
    const vinculo = await app.inject({
      method: 'PUT',
      url: URL_VINCULO,
      headers: { 'x-papel': 'MASTER' },
      payload: { pessoaId: PESSOA },
    });

    expect(busca.statusCode).toBe(HTTP_STATUS.OK);
    expect(vinculo.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(vincularPessoaAConversa).not.toHaveBeenCalled();
  });

  it.each(['DONO', 'OPERADOR'])('%s entra nas duas rotas', async (papel) => {
    const busca = await app.inject({
      method: 'GET',
      url: `${URL_BUSCA}?busca=Ana`,
      headers: { 'x-papel': papel },
    });
    const vinculo = await app.inject({
      method: 'PUT',
      url: URL_VINCULO,
      headers: { 'x-papel': papel },
      payload: { pessoaId: PESSOA },
    });

    expect(busca.statusCode).toBe(HTTP_STATUS.OK);
    expect(vinculo.statusCode).toBe(HTTP_STATUS.OK);
  });

  it('BOT leva 403 nas duas rotas e nada é chamado', async () => {
    const busca = await app.inject({
      method: 'GET',
      url: `${URL_BUSCA}?busca=Ana`,
      headers: { 'x-papel': 'BOT' },
    });
    const vinculo = await app.inject({
      method: 'PUT',
      url: URL_VINCULO,
      headers: { 'x-papel': 'BOT' },
      payload: { pessoaId: PESSOA },
    });

    expect(busca.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(vinculo.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(buscarPessoasDaConversa).not.toHaveBeenCalled();
    expect(vincularPessoaAConversa).not.toHaveBeenCalled();
  });
});

describe('busca', () => {
  it('repassa texto ou ids (separados por vírgula) e o limite como número', async () => {
    await app.inject({ method: 'GET', url: `${URL_BUSCA}?busca=Ana&limite=${LIMITE_DE_TESTE}` });

    expect(buscarPessoasDaConversa).toHaveBeenLastCalledWith(
      { tenantId: TENANT, userId: USUARIO, role: 'OPERADOR' },
      CONVERSA,
      { busca: 'Ana', limite: LIMITE_DE_TESTE },
    );

    await app.inject({ method: 'GET', url: `${URL_BUSCA}?ids=${PESSOA},${PESSOA}` });

    expect(buscarPessoasDaConversa).toHaveBeenLastCalledWith(expect.any(Object), CONVERSA, {
      ids: [PESSOA, PESSOA],
    });
  });

  it('id de conversa inválido: 400, sem chamar o service', async () => {
    const resposta = await app.inject({
      method: 'GET',
      url: '/atendimento/conversas/nao-e-uuid/pessoas-para-vinculo?busca=Ana',
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(buscarPessoasDaConversa).not.toHaveBeenCalled();
  });
});

describe('vínculo', () => {
  it('pessoaId que não é uuid: 400, sem chamar o service', async () => {
    const resposta = await app.inject({
      method: 'PUT',
      url: URL_VINCULO,
      payload: { pessoaId: 'x' },
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(vincularPessoaAConversa).not.toHaveBeenCalled();
  });

  it('corpo com campo extra: 400 (o schema é estrito)', async () => {
    const resposta = await app.inject({
      method: 'PUT',
      url: URL_VINCULO,
      payload: { pessoaId: PESSOA, tenantId: TENANT },
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(vincularPessoaAConversa).not.toHaveBeenCalled();
  });

  it('entrada válida: devolve o resultado do service', async () => {
    const resposta = await app.inject({
      method: 'PUT',
      url: URL_VINCULO,
      payload: { pessoaId: PESSOA },
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(vincularPessoaAConversa).toHaveBeenCalledWith(expect.any(Object), CONVERSA, PESSOA);
    expect(resposta.json()).toMatchObject({ data: { alterou: true } });
  });
});
