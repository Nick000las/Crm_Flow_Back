/**
 * @file Rotas SEM login do link de autoagendamento (S3-B01), sob `/public`
 * (`Module.registerPublicRoutes`). O app já põe o limite por IP de todo `/public` e os
 * cabeçalhos de privacidade (sem cache, sem indexação, sem Referer); aqui entram os limites por IP
 * no link e por link em toda rota e, para reservar e para entrar na lista de espera (S3-B02), outros
 * bem mais curtos, separados para cada uma: por IP (conta todo pedido, até o inválido), por IP no link
 * e por link (contam só o corpo válido). O de IP no link vem antes do de link e é bem menor: o pedido
 * que ele barra não gasta o do link. A chave do limite é o hash do token, nunca o token. O log leva só
 * ids: nunca nome nem telefone.
 */
import { AppError } from '#core/errors/app-error.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';
import { sendSuccess } from '#shared/http/response.js';

import { LIMITES_DO_LINK, ROTA_PUBLICA_DO_AGENDAMENTO } from '../constants/link-de-agendamento.js';
import {
  entrarNaEsperaPublicaBodySchema,
  horariosPublicosQuerySchema,
  reservarPublicoBodySchema,
} from '../schemas/links-de-agendamento.schema.js';
import {
  abrirAgendamentoPublico,
  horariosDoLinkPublico,
  reservarPeloLink,
} from '../services/agendamento-publico.service.js';
import {
  entrarNaEsperaPeloLink,
  listaDeEsperaDaPagina,
} from '../services/lista-de-espera-pelo-link.service.js';
import { hashDoTokenDoLink } from '../services/token-do-link.js';

/** @param {import('fastify').FastifyRequest} request */
const hashDaRota = (request) =>
  hashDoTokenDoLink(String(/** @type {any} */ (request.params).token)).toString('hex');

/**
 * Um limitador manual (o `rateLimit()` de rota seria pulado: o plugin marca o pedido depois do
 * limite por IP de `/public` e não roda um segundo) que responde 429 com `Retry-After`.
 *
 * @param {import('fastify').FastifyInstance} app
 * @param {{ MAX: number, JANELA: string }} limite
 * @param {(request: import('fastify').FastifyRequest) => string} chave
 * @param {string} mensagem
 * @returns {(request: import('fastify').FastifyRequest, reply: import('fastify').FastifyReply) =>
 *   Promise<void>}
 */
function limitador(app, limite, chave, mensagem) {
  const checar = app.createRateLimit({
    max: limite.MAX,
    timeWindow: limite.JANELA,
    keyGenerator: chave,
  });

  return async (req, reply) => {
    const resultado = await checar(req);

    if (!resultado.isAllowed && resultado.isExceeded) {
      reply.header('Retry-After', String(resultado.ttlInSeconds));

      throw new AppError({
        statusCode: HTTP_STATUS.TOO_MANY_REQUESTS,
        code: ERROR_CODES.RATE_LIMITED,
        message: mensagem,
      });
    }
  };
}

/**
 * Rotas sem login do link de autoagendamento.
 *
 * - `GET /public/agendar/:token`: `{ empresa, escopo, fuso, servicos, aviso, listaDeEspera }`.
 * - `GET /public/agendar/:token/horarios?servicoId=&de=AAAA-MM-DD&dias=`: `{ fuso, horarios }`,
 *   só os livres, de até 7 dias.
 * - `POST /public/agendar/:token/reservas`: 201 `{ agendado: true }`, sempre a mesma resposta.
 * - `POST /public/agendar/:token/lista-de-espera` (S3-B02): 201 `{ naLista: true }`, sempre a
 *   mesma resposta.
 *
 * Link que não abre: 404 igual para todo motivo.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasPublicasDoAgendamento(app) {
  /** @param {string} nome @param {keyof typeof LIMITES_DO_LINK} limite @param {string} mensagem */
  const porIp = (nome, limite, mensagem) =>
    limitador(app, LIMITES_DO_LINK[limite], (req) => `${nome}-ip-${req.ip}`, mensagem);

  /**
   * O de IP no link e, só para quem passou, o do link.
   *
   * @param {string} nome
   * @param {{ ipELink: keyof typeof LIMITES_DO_LINK, link: keyof typeof LIMITES_DO_LINK }} limites
   * @param {{ ip: string, link: string }} mensagens
   */
  const porLink = (nome, limites, mensagens) => {
    const doIpNoLink = limitador(
      app,
      LIMITES_DO_LINK[limites.ipELink],
      (req) => `${nome}-ip-link-${req.ip}-${hashDaRota(req)}`,
      mensagens.ip,
    );
    const doLink = limitador(
      app,
      LIMITES_DO_LINK[limites.link],
      (req) => `${nome}-link-${hashDaRota(req)}`,
      mensagens.link,
    );

    /** @type {typeof doLink} */
    return async (req, reply) => {
      await doIpNoLink(req, reply);
      await doLink(req, reply);
    };
  };

  const MUITAS_LEITURAS = 'Muitas tentativas neste link. Tente de novo em instantes.';
  const leituras = porLink(
    'agendar',
    { ipELink: 'LEITURA_POR_IP_E_LINK', link: 'LEITURA_POR_LINK' },
    { ip: MUITAS_LEITURAS, link: MUITAS_LEITURAS },
  );
  const MUITAS_RESERVAS = 'Muitos agendamentos seguidos. Tente de novo mais tarde.';
  const reservasPorIp = porIp('agendar-reservas', 'RESERVAS_POR_IP', MUITAS_RESERVAS);
  const contarReserva = porLink(
    'agendar-reservas',
    { ipELink: 'RESERVAS_POR_IP_E_LINK', link: 'RESERVAS_POR_LINK' },
    {
      ip: MUITAS_RESERVAS,
      link: 'Muitos agendamentos neste link agora. Tente de novo mais tarde.',
    },
  );
  const MUITAS_ESPERAS = 'Muitos pedidos seguidos. Tente de novo mais tarde.';
  const esperasPorIp = porIp('agendar-esperas', 'ESPERAS_POR_IP', MUITAS_ESPERAS);
  const contarEspera = porLink(
    'agendar-esperas',
    { ipELink: 'ESPERAS_POR_IP_E_LINK', link: 'ESPERAS_POR_LINK' },
    { ip: MUITAS_ESPERAS, link: 'Muitos pedidos neste link agora. Tente de novo mais tarde.' },
  );

  app.get(ROTA_PUBLICA_DO_AGENDAMENTO, { preHandler: leituras }, async (req, reply) => {
    const { linkId, resposta } = await abrirAgendamentoPublico(
      /** @type {any} */ (req.params).token,
      { listaDeEspera: listaDeEsperaDaPagina },
    );

    req.log.info({ linkDeAgendamentoId: linkId }, 'Link de agendamento lido');

    return sendSuccess(reply, resposta);
  });

  app.get(
    `${ROTA_PUBLICA_DO_AGENDAMENTO}/horarios`,
    { preHandler: leituras },
    async (req, reply) => {
      const consulta = horariosPublicosQuerySchema.parse(req.query ?? {});
      const { resposta } = await horariosDoLinkPublico(
        /** @type {any} */ (req.params).token,
        consulta,
      );

      return sendSuccess(reply, resposta);
    },
  );

  app.post(
    `${ROTA_PUBLICA_DO_AGENDAMENTO}/reservas`,
    { preHandler: [reservasPorIp, leituras] },
    async (req, reply) => {
      const corpo = reservarPublicoBodySchema.parse(req.body ?? {});

      await contarReserva(req, reply);

      const { linkId, reservaId, isca } = await reservarPeloLink(
        /** @type {any} */ (req.params).token,
        /** @type {any} */ (corpo),
      );

      req.log.info(
        { linkDeAgendamentoId: linkId, reservaId, isca },
        isca ? 'Link de agendamento: campo-isca preenchido' : 'Reserva pelo link de agendamento',
      );

      return sendSuccess(reply, { agendado: true }, HTTP_STATUS.CREATED);
    },
  );

  app.post(
    `${ROTA_PUBLICA_DO_AGENDAMENTO}/lista-de-espera`,
    { preHandler: [esperasPorIp, leituras] },
    async (req, reply) => {
      const corpo = entrarNaEsperaPublicaBodySchema.parse(req.body ?? {});

      await contarEspera(req, reply);

      const { linkId, entradaId, isca } = await entrarNaEsperaPeloLink(
        /** @type {any} */ (req.params).token,
        /** @type {any} */ (corpo),
      );

      req.log.info(
        { linkDeAgendamentoId: linkId, entradaId, isca },
        isca
          ? 'Lista de espera pelo link: campo-isca preenchido'
          : 'Entrada na lista de espera pelo link de agendamento',
      );

      return sendSuccess(reply, { naLista: true }, HTTP_STATUS.CREATED);
    },
  );
}
