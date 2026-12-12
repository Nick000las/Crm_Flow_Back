/**
 * @file Testes de rota da rejeição com motivo e das métricas de aprovação (S2-A15): corpo estrito
 * (motivo de lista fechada, texto curto), papéis e delegação ao service com o tenant do token.
 */
import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { registerErrorHandlers } from '#core/errors/error-handler.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { registrarFerramentas } from '../registro.js';
import { metricasDeAprovacaoPorAcao, rejeitarChamada } from '../services/aprovacao.service.js';

vi.mock('#core/tenant/feature-flags.js', () => ({
  exigirFeature: vi.fn(() => async () => {}),
}));

vi.mock('../services/aprovacao.service.js');

const TENANT = '00000000-0000-4000-8000-000000000001';
const USUARIO = '00000000-0000-4000-8000-0000000000a1';
const CONVERSA = '00000000-0000-4000-8000-0000000000b1';
const CHAMADA = '00000000-0000-4000-8000-0000000000c1';
const REJEITAR = `/atendimento/conversas/${CONVERSA}/ferramentas/${CHAMADA}/rejeitar`;
const METRICAS = '/atendimento/configuracao/ferramentas/metricas';
const TEXTO_LONGO = 201;
const DIAS_DEMAIS = 91;
const JANELA_PADRAO = 30;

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
  registrarFerramentas(app);
  await app.ready();
});

describe('rejeitar com motivo (S2-A15)', () => {
  it('entrega o motivo e o texto ao service com o tenant e o usuário do token', async () => {
    rejeitarChamada.mockResolvedValue({ id: CHAMADA });

    const resposta = await app.inject({
      method: 'POST',
      url: REJEITAR,
      payload: { motivo: 'tom_inadequado', texto: 'Muito seco' },
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);

    expect(rejeitarChamada).toHaveBeenCalledWith(
      { tenantId: TENANT, userId: USUARIO, role: 'DONO' },
      CONVERSA,
      CHAMADA,
      { motivo: 'tom_inadequado', texto: 'Muito seco' },
    );
  });

  it('sem corpo continua valendo (quem integra por API)', async () => {
    rejeitarChamada.mockResolvedValue({ id: CHAMADA });

    const resposta = await app.inject({ method: 'POST', url: REJEITAR });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
  });

  it.each([
    ['motivo fora da lista', { motivo: 'qualquer' }],
    ['texto sem motivo', { texto: 'solto' }],
    ['texto longo demais', { motivo: 'outro', texto: 'a'.repeat(TEXTO_LONGO) }],
    ['campo extra', { motivo: 'outro', extra: 1 }],
  ])('recusa %s com 400, sem chamar o service', async (_nome, payload) => {
    const resposta = await app.inject({ method: 'POST', url: REJEITAR, payload });

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(rejeitarChamada).not.toHaveBeenCalled();
  });
});

describe('métricas de aprovação por ação (S2-A15)', () => {
  it('DONO e MASTER leem; operador leva 403', async () => {
    metricasDeAprovacaoPorAcao.mockResolvedValue({ janelaDias: JANELA_PADRAO, itens: [] });

    for (const papel of ['DONO', 'MASTER']) {
      const resposta = await app.inject({
        method: 'GET',
        url: METRICAS,
        headers: { 'x-papel': papel },
      });

      expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    }

    const operador = await app.inject({
      method: 'GET',
      url: METRICAS,
      headers: { 'x-papel': 'OPERADOR' },
    });

    expect(operador.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
  });

  it('usa o tenant do token, janela de 30 dias por padrão e recusa janela absurda', async () => {
    metricasDeAprovacaoPorAcao.mockResolvedValue({ janelaDias: JANELA_PADRAO, itens: [] });

    await app.inject({ method: 'GET', url: METRICAS });

    expect(metricasDeAprovacaoPorAcao).toHaveBeenCalledWith(TENANT, { dias: JANELA_PADRAO });

    const demais = await app.inject({ method: 'GET', url: `${METRICAS}?dias=${DIAS_DEMAIS}` });

    expect(demais.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
  });
});
