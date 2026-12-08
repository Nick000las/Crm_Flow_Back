/**
 * @file Testes de rota da auditoria do bot (S1-D09): papel, formato e delegação.
 */
import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { registerErrorHandlers } from '#core/errors/error-handler.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { consultarAuditoriaDaConversa } from '../services/auditoria.service.js';
import { registrarRotasDaAuditoria } from './auditoria.controller.js';

vi.mock('#core/tenant/feature-flags.js', () => ({
  exigirFeature: vi.fn(() => async () => {}),
}));

vi.mock('../services/auditoria.service.js');

const PAGINA_PADRAO = 20;
const TENANT = '00000000-0000-4000-8000-000000000001';
const USUARIO = '00000000-0000-4000-8000-0000000000a1';
const CONVERSA = '00000000-0000-4000-8000-0000000000b1';
const URL = `/atendimento/conversas/${CONVERSA}/auditoria-bot`;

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
  registrarRotasDaAuditoria(app);
  await app.ready();

  vi.mocked(consultarAuditoriaDaConversa).mockResolvedValue({ itens: [], proximoCursor: null });
});

describe('auditoria das respostas do bot', () => {
  it.each(['OPERADOR', 'BOT'])('%s → 403', async (papel) => {
    const resposta = await app.inject({ method: 'GET', url: URL, headers: { 'x-papel': papel } });

    expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
  });

  it('delega com a página padrão', async () => {
    const resposta = await app.inject({ method: 'GET', url: URL });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);

    expect(consultarAuditoriaDaConversa).toHaveBeenCalledWith(
      { tenantId: TENANT, userId: USUARIO, role: 'DONO' },
      CONVERSA,
      { limite: PAGINA_PADRAO },
    );
  });

  it.each(['?limite=0', '?limite=51', '?cursor=x', '?outro=1'])('%s → 400', async (query) => {
    const resposta = await app.inject({ method: 'GET', url: `${URL}${query}` });

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
  });
});
