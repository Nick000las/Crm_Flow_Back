/**
 * @file CONTROLLER: expediente semanal de um recurso. HTTP fino, atrás da flag `agenda.base`.
 */
import { sendSuccess } from '#shared/http/response.js';

import { definirExpedienteBodySchema } from '../schemas/expediente.schema.js';
import { recursoIdParamSchema } from '../schemas/recursos.schema.js';
import { definirExpediente, obterExpediente } from '../services/expediente.service.js';
import { GESTAO, SO_LEITURA } from './acesso.js';

/**
 * CONTROLLER: expediente semanal, em horário local da empresa.
 *
 * - `GET /agenda/recursos/:id/expediente`: `{ intervalos: [{ diaSemana, inicio: "HH:MM", fim }] }`
 *   (0 = domingo; `fim` até "24:00"). Qualquer papel.
 * - `PUT /agenda/recursos/:id/expediente` `{ intervalos }`: troca o expediente inteiro. Só
 *   DONO/MASTER.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasExpediente(app) {
  app.get('/agenda/recursos/:id/expediente', SO_LEITURA, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const { id } = recursoIdParamSchema.parse(req.params);

    return sendSuccess(reply, await obterExpediente(tenantId, id));
  });

  app.put('/agenda/recursos/:id/expediente', GESTAO, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const { id } = recursoIdParamSchema.parse(req.params);
    const { intervalos } = definirExpedienteBodySchema.parse(req.body);

    return sendSuccess(reply, await definirExpediente(tenantId, id, intervalos));
  });
}
