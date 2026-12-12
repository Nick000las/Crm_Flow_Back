/**
 * @file CONTROLLER: consulta de horários livres de um recurso. HTTP fino, atrás da flag
 * `agenda.base`.
 */
import { sendSuccess } from '#shared/http/response.js';

import { horariosQuerySchema } from '../schemas/horarios.schema.js';
import { recursoIdParamSchema } from '../schemas/recursos.schema.js';
import { listarHorariosLivres } from '../services/horarios.service.js';
import { SO_LEITURA } from './acesso.js';

/**
 * CONTROLLER: horários livres.
 *
 * - `GET /agenda/recursos/:id/horarios-livres?servicoId=&de=&ate=&passoMinutos=`: `{ fuso,
 *   horarios: [{ inicio, fim, data }] }`, de até 62 dias. Qualquer papel. Considera expediente,
 *   bloqueios e a regra AG-06; os agendamentos entram com o S2-B02.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasHorarios(app) {
  app.get('/agenda/recursos/:id/horarios-livres', SO_LEITURA, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const { id } = recursoIdParamSchema.parse(req.params);
    const { servicoId, de, ate, passoMinutos } = horariosQuerySchema.parse(req.query);

    return sendSuccess(
      reply,
      await listarHorariosLivres(tenantId, { recursoId: id, servicoId, de, ate, passoMinutos }),
    );
  });
}
