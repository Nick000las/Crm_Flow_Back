/**
 * @file Testes de rota das rotinas do bot (S2-A02): só o DONO, corpo estrito, 201 na criação e
 * delegação ao service com o tenant e o usuário do token.
 */
import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { registerErrorHandlers } from '#core/errors/error-handler.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { registrarRotinas } from '../registro.js';
import {
  apagarRotinaDoTenant,
  criarRotina,
  definirAtivaDaRotina,
  editarRotina,
  listarRotinasDoTenant,
  listarVersoesDaRotina,
  obterRotina,
  previaDaRotina,
} from '../services/rotinas.service.js';

vi.mock('#core/tenant/feature-flags.js', () => ({
  exigirFeature: vi.fn(() => async () => {}),
}));

vi.mock('../services/rotinas.service.js');

const TENANT = '00000000-0000-4000-8000-000000000001';
const USUARIO = '00000000-0000-4000-8000-0000000000a1';
const ID = '00000000-0000-4000-8000-0000000000b1';
const URL = '/atendimento/configuracao/rotinas';
const VERSAO = 2;
const CORPO = Object.freeze({
  titulo: 'Orçamento de transplante',
  quandoUsar: 'quando o cliente pedir orçamento',
  passos: 'Pergunte o nome, o perfil e o prazo.',
});

let app;

beforeEach(async () => {
  vi.clearAllMocks();

  if (app) {
    await app.close();
  }

  app = Fastify();
  app.decorateRequest('tenantContext', null);

  app.addHook('onRequest', async (req) => {
    req.tenantContext = {
      tenantId: TENANT,
      userId: USUARIO,
      role: req.headers['x-papel'] ?? 'DONO',
    };
  });

  registerErrorHandlers(app);
  registrarRotinas(app);
  await app.ready();
});

const ROTAS = [
  ['GET', URL],
  ['POST', URL],
  ['POST', `${URL}/previa`],
  ['GET', `${URL}/${ID}`],
  ['PUT', `${URL}/${ID}`],
  ['PUT', `${URL}/${ID}/ativa`],
  ['DELETE', `${URL}/${ID}`],
  ['GET', `${URL}/${ID}/versoes`],
];

describe('papel: só o DONO', () => {
  it.each(ROTAS)('%s %s para OPERADOR, MASTER ou BOT → 403', async (method, url) => {
    for (const papel of ['OPERADOR', 'MASTER', 'BOT']) {
      const resposta = await app.inject({
        method,
        url,
        headers: { 'x-papel': papel },
        payload: method === 'GET' || method === 'DELETE' ? undefined : CORPO,
      });

      expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    }

    for (const fn of [criarRotina, editarRotina, listarRotinasDoTenant, apagarRotinaDoTenant]) {
      expect(fn).not.toHaveBeenCalled();
    }
  });
});

describe('delegação', () => {
  it('GET lista do tenant do token', async () => {
    listarRotinasDoTenant.mockResolvedValue({ itens: [], limites: {} });

    const resposta = await app.inject({ method: 'GET', url: URL });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(listarRotinasDoTenant).toHaveBeenCalledWith(TENANT);
  });

  it('POST cria com 201, padrões aplicados e o usuário do token', async () => {
    criarRotina.mockResolvedValue({ id: ID });

    const resposta = await app.inject({ method: 'POST', url: URL, payload: CORPO });

    expect(resposta.statusCode).toBe(HTTP_STATUS.CREATED);

    expect(criarRotina).toHaveBeenCalledWith(TENANT, {
      conteudo: { ...CORPO, aoTerminar: 'voltar_ao_fluxo', ferramentas: [] },
      usuarioId: USUARIO,
    });
  });

  it('PUT separa a versão do conteúdo', async () => {
    editarRotina.mockResolvedValue({ id: ID });

    const resposta = await app.inject({
      method: 'PUT',
      url: `${URL}/${ID}`,
      payload: { ...CORPO, quandoTermina: '', versao: VERSAO },
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);

    expect(editarRotina).toHaveBeenCalledWith(TENANT, ID, {
      conteudo: {
        ...CORPO,
        quandoTermina: null,
        aoTerminar: 'voltar_ao_fluxo',
        ferramentas: [],
      },
      versao: VERSAO,
      usuarioId: USUARIO,
    });
  });

  it('PUT /ativa, DELETE, GET /versoes, GET /:id e POST /previa', async () => {
    definirAtivaDaRotina.mockResolvedValue({ id: ID, ativa: true });
    apagarRotinaDoTenant.mockResolvedValue({ id: ID, removida: true });
    listarVersoesDaRotina.mockResolvedValue({ itens: [] });
    obterRotina.mockResolvedValue({ id: ID });
    previaDaRotina.mockResolvedValue({ lista: '', detalhe: '' });

    const respostas = await Promise.all([
      app.inject({ method: 'PUT', url: `${URL}/${ID}/ativa`, payload: { ativa: true } }),
      app.inject({ method: 'DELETE', url: `${URL}/${ID}` }),
      app.inject({ method: 'GET', url: `${URL}/${ID}/versoes` }),
      app.inject({ method: 'GET', url: `${URL}/${ID}` }),
      app.inject({ method: 'POST', url: `${URL}/previa`, payload: CORPO }),
    ]);

    expect(respostas.map((r) => r.statusCode)).toEqual(
      Array(respostas.length).fill(HTTP_STATUS.OK),
    );

    expect(definirAtivaDaRotina).toHaveBeenCalledWith(TENANT, ID, {
      ativa: true,
      usuarioId: USUARIO,
    });

    expect(apagarRotinaDoTenant).toHaveBeenCalledWith(TENANT, ID);
    expect(previaDaRotina).toHaveBeenCalledWith(TENANT, expect.objectContaining(CORPO));
  });
});

describe('validação (400, sem chamar o service)', () => {
  it.each([
    ['chave desconhecida', 'POST', URL, { ...CORPO, tenantId: TENANT }],
    ['passo a passo curto', 'POST', URL, { ...CORPO, passos: 'curto' }],
    ['PUT sem versão', 'PUT', `${URL}/${ID}`, CORPO],
    ['ativa não booleana', 'PUT', `${URL}/${ID}/ativa`, { ativa: 'sim' }],
    ['id inválido', 'PUT', `${URL}/123`, { ...CORPO, versao: 1 }],
  ])('%s', async (_caso, method, url, payload) => {
    const resposta = await app.inject({ method, url, payload });

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(criarRotina).not.toHaveBeenCalled();
    expect(editarRotina).not.toHaveBeenCalled();
    expect(definirAtivaDaRotina).not.toHaveBeenCalled();
  });

  it('o erro aponta o campo e ensina', async () => {
    const resposta = await app.inject({
      method: 'POST',
      url: URL,
      payload: { ...CORPO, titulo: 'Oi' },
    });

    expect(resposta.json().error.fields.titulo[0]).toContain('pelo menos 3 letras');
  });
});
