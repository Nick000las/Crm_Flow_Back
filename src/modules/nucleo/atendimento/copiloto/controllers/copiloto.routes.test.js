/**
 * @file Testes de rota do copiloto do atendente (S2-G01, S2-G02): papéis (MASTER não), ids,
 * corpo e delegação ao service.
 */
import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { registerErrorHandlers } from '#core/errors/error-handler.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { registrarCopiloto } from '../registro.js';
import { consultarBase } from '../services/consulta.service.js';
import { melhorarTexto, resumirConversa, sugerirResposta } from '../services/copiloto.service.js';

vi.mock('#core/tenant/feature-flags.js', () => ({
  exigirFeature: vi.fn(() => async () => {}),
}));

vi.mock('../services/consulta.service.js');
vi.mock('../services/copiloto.service.js');

const TENANT = '00000000-0000-4000-8000-000000000001';
const USUARIO = '00000000-0000-4000-8000-0000000000a1';
const CONVERSA = '00000000-0000-4000-8000-0000000000b1';
const BASE = `/atendimento/conversas/${CONVERSA}/copiloto`;
const LONGO = 4_097;
const PERGUNTA_LONGA = 301;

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
      role: req.headers['x-papel'] ?? 'OPERADOR',
    };
  });

  registerErrorHandlers(app);
  registrarCopiloto(app);
  await app.ready();

  sugerirResposta.mockResolvedValue({ disponivel: true, texto: 'Oi' });
  melhorarTexto.mockResolvedValue({ disponivel: true, texto: 'Olá' });
  resumirConversa.mockResolvedValue({ disponivel: true, resumo: 'Resumo' });
});

const chamar = (url, { papel = 'OPERADOR', body = undefined } = {}) =>
  app.inject({ method: 'POST', url, headers: { 'x-papel': papel }, payload: body ?? {} });

describe('papéis', () => {
  it.each(['OPERADOR', 'DONO'])('%s usa as três rotas', async (papel) => {
    for (const [rota, body] of [
      ['sugestao', {}],
      ['melhorar', { texto: 'oi' }],
      ['resumo', {}],
    ]) {
      const r = await chamar(`${BASE}/${rota}`, { papel, body });

      expect(r.statusCode).toBe(HTTP_STATUS.OK);
    }
  });

  it.each(['MASTER', 'BOT'])('%s recebe 403 e nada é chamado', async (papel) => {
    const r = await chamar(`${BASE}/sugestao`, { papel });

    expect(r.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(sugerirResposta).not.toHaveBeenCalled();
  });
});

describe('entrada e delegação', () => {
  it('passa o leitor e o texto ao service', async () => {
    const r = await chamar(`${BASE}/melhorar`, { body: { texto: '  ola  ' } });

    expect(r.statusCode).toBe(HTTP_STATUS.OK);

    expect(melhorarTexto).toHaveBeenCalledWith(
      { tenantId: TENANT, userId: USUARIO, role: 'OPERADOR' },
      CONVERSA,
      'ola',
    );

    expect(JSON.parse(r.body).data).toEqual({ disponivel: true, texto: 'Olá' });
  });

  it('id inválido, texto vazio, grande ou campo extra: 400', async () => {
    const invalidas = [
      chamar('/atendimento/conversas/x/copiloto/resumo'),
      chamar(`${BASE}/melhorar`, { body: { texto: '   ' } }),
      chamar(`${BASE}/melhorar`, { body: { texto: 'a'.repeat(LONGO) } }),
      chamar(`${BASE}/melhorar`, { body: { texto: 'oi', tenantId: TENANT } }),
      chamar(`${BASE}/sugestao`, { body: { qualquer: 1 } }),
    ];

    for (const r of await Promise.all(invalidas)) {
      expect(r.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    }

    expect(melhorarTexto).not.toHaveBeenCalled();
  });
});

describe('consulta à base (S3-D06)', () => {
  it('passa o leitor e a pergunta ao service', async () => {
    consultarBase.mockResolvedValue({ disponivel: false, motivo: 'base_nao_cobre' });

    const r = await chamar(`${BASE}/consulta`, { body: { pergunta: '  qual a garantia? ' } });

    expect(r.statusCode).toBe(HTTP_STATUS.OK);

    expect(consultarBase).toHaveBeenCalledWith(
      { tenantId: TENANT, userId: USUARIO, role: 'OPERADOR' },
      CONVERSA,
      'qual a garantia?',
    );
  });

  it.each([
    {},
    { pergunta: 'oi' },
    { pergunta: 'x'.repeat(PERGUNTA_LONGA) },
    { pergunta: 'garantia', a: 1 },
  ])('corpo inválido %o é 400', async (body) => {
    const r = await chamar(`${BASE}/consulta`, { body });

    expect(r.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(consultarBase).not.toHaveBeenCalled();
  });

  it('MASTER recebe 403', async () => {
    const r = await chamar(`${BASE}/consulta`, { papel: 'MASTER', body: { pergunta: 'garantia' } });

    expect(r.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(consultarBase).not.toHaveBeenCalled();
  });
});
