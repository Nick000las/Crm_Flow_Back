/* eslint-disable no-magic-numbers -- contagens dos limites nos casos de teste */
import { randomUUID } from 'node:crypto';

import rateLimit from '@fastify/rate-limit';
import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HTTP_STATUS } from '#shared/constants/index.js';

import { LIMITES_DO_LINK as LIMITES } from '../constants/link-de-agendamento.js';
import { registrarRotasPublicasDoAgendamento } from './agendamento-publico.controller.js';

/** Limites das rotas públicas do link: um IP sozinho nunca fecha o link para os outros clientes. */
vi.mock('../services/agendamento-publico.service.js', () => ({
  abrirAgendamentoPublico: vi.fn(async () => ({ linkId: 'l', resposta: {} })),
  horariosDoLinkPublico: vi.fn(async () => ({ resposta: {} })),
  reservarPeloLink: vi.fn(async () => ({ linkId: 'l', reservaId: 'r', isca: false })),
}));

vi.mock('../services/lista-de-espera-pelo-link.service.js', () => ({
  entrarNaEsperaPeloLink: vi.fn(async () => ({ linkId: 'l', entradaId: 'e', isca: false })),
  listaDeEsperaDaPagina: vi.fn(),
}));

const LINK = `/agendar/${'a'.repeat(43)}`;
const ATACANTE = '10.0.0.1';
const CLIENTE = '10.0.0.2';
const { OK, CREATED, BAD_REQUEST, TOO_MANY_REQUESTS } = HTTP_STATUS;

const contato = () => ({
  servicoId: randomUUID(),
  nome: 'Cliente',
  telefone: '(11) 98888-7777',
  aceite: true,
  chave: randomUUID(),
});
const ROTAS = {
  reservas: () => ({
    ...contato(),
    recursoId: randomUUID(),
    inicio: new Date(Date.now() + 86_400_000).toISOString(),
  }),
  'lista-de-espera': () => ({
    ...contato(),
    dataDe: '2030-01-10',
    dataAte: '2030-01-11',
    periodo: 'qualquer',
  }),
};

describe('limites do link público de agendamento', () => {
  let app;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    app = Fastify();
    await app.register(rateLimit, { global: false });

    app.setErrorHandler((erro, _req, reply) =>
      reply.status(erro.name === 'ZodError' ? BAD_REQUEST : (erro.statusCode ?? 500)).send({}),
    );

    registrarRotasPublicasDoAgendamento(app);
  });

  afterEach(async () => {
    await app.close();
    vi.useRealTimers();
  });

  const abrir = async (ip) =>
    (await app.inject({ method: 'GET', url: LINK, remoteAddress: ip })).statusCode;

  const enviar = async (rota, payload, ip) =>
    (await app.inject({ method: 'POST', url: `${LINK}/${rota}`, payload, remoteAddress: ip }))
      .statusCode;

  it('leitura: um IP estoura o dele e o link continua aberto para os outros', async () => {
    const respostas = [];

    for (let i = 0; i < LIMITES.LEITURA_POR_LINK.MAX + 10; i += 1) {
      respostas.push(await abrir(ATACANTE));
    }

    expect(respostas.filter((status) => status === OK)).toHaveLength(
      LIMITES.LEITURA_POR_IP_E_LINK.MAX,
    );

    expect(respostas.at(-1)).toBe(TOO_MANY_REQUESTS);
    expect(await abrir(CLIENTE)).toBe(OK);
  });

  it('o limite de um IP no link é no máximo um quinto do limite do link', () => {
    for (const nome of ['LEITURA', 'RESERVAS', 'ESPERAS']) {
      const doIp = LIMITES[`${nome}_POR_IP_E_LINK`];
      const doLink = LIMITES[`${nome}_POR_LINK`];

      expect(doIp.JANELA).toBe(doLink.JANELA);
      expect(doIp.MAX * 5).toBeLessThanOrEqual(doLink.MAX);
    }
  });

  describe.each([
    ['reservas', 'RESERVAS'],
    ['lista-de-espera', 'ESPERAS'],
  ])('%s', (rota, nome) => {
    it('corpo inválido gasta o limite do IP, não o do link', async () => {
      const doIp = LIMITES[`${nome}_POR_IP`].MAX;

      for (let ip = 1; ip * doIp <= LIMITES[`${nome}_POR_LINK`].MAX + doIp; ip += 1) {
        for (let i = 0; i < doIp; i += 1) {
          expect(await enviar(rota, { invalido: true }, `10.1.0.${ip}`)).toBe(BAD_REQUEST);
        }

        expect(await enviar(rota, { invalido: true }, `10.1.0.${ip}`)).toBe(TOO_MANY_REQUESTS);
      }

      expect(await enviar(rota, ROTAS[rota](), CLIENTE)).toBe(CREATED);
    });

    it('um IP insistindo por uma hora não fecha o link', async () => {
      let aceitos = 0;

      for (let rodada = 0; rodada < 4; rodada += 1) {
        for (let i = 0; i < 10; i += 1) {
          aceitos += (await enviar(rota, ROTAS[rota](), ATACANTE)) === CREATED ? 1 : 0;
        }

        // Passa a janela do limite por IP (15 minutos), não a do link (1 hora).
        vi.setSystemTime(Date.now() + 14.9 * 60_000 + 10_000);
      }

      expect(aceitos).toBe(LIMITES[`${nome}_POR_IP_E_LINK`].MAX);
      expect(await enviar(rota, ROTAS[rota](), CLIENTE)).toBe(CREATED);
    });

    it('o link tem o próprio teto, somando todos os IPs', async () => {
      const max = LIMITES[`${nome}_POR_LINK`].MAX;

      for (let i = 0; i < max; i += 1) {
        expect(await enviar(rota, ROTAS[rota](), `10.2.${i}.1`)).toBe(CREATED);
      }

      expect(await enviar(rota, ROTAS[rota](), CLIENTE)).toBe(TOO_MANY_REQUESTS);
    });
  });
});
