/**
 * @file Transporte HTTP das preferências de interface do usuário (`/auth/preferencias`).
 * O usuário sai sempre do token autenticado; o corpo só traz o que muda.
 * @layer controller
 */
import { sendSuccess } from '#shared/http/response.js';

import { atualizarPreferenciasBodySchema } from '../schemas/preferencias.schema.js';
import { atualizarPreferencias, obterPreferencias } from '../services/preferencias.service.js';

/**
 * @param {import('fastify').FastifyRequest} request
 * @param {import('fastify').FastifyReply} response
 */
export async function getPreferencias(request, response) {
  const { tenantId, userId } = request.tenantContext;

  response.header('Cache-Control', 'no-store');

  return sendSuccess(response, await obterPreferencias({ tenantId, userId }));
}

/**
 * @param {import('fastify').FastifyRequest} request
 * @param {import('fastify').FastifyReply} response
 */
export async function putPreferencias(request, response) {
  const alteracoes = atualizarPreferenciasBodySchema.parse(request.body);
  const { tenantId, userId } = request.tenantContext;

  const preferencias = await atualizarPreferencias({ tenantId, userId, alteracoes });

  // Só os nomes dos campos alterados: os valores são escolhas de tela do usuário.
  request.log.info({ campos: camposAlterados(alteracoes) }, 'Preferências de interface salvas');

  response.header('Cache-Control', 'no-store');

  return sendSuccess(response, preferencias);
}

/** @param {Record<string, object>} alteracoes */
function camposAlterados(alteracoes) {
  return Object.entries(alteracoes).flatMap(([secao, campos]) =>
    Object.keys(campos).map((campo) => `${secao}.${campo}`),
  );
}
