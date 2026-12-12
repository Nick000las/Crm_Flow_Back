/**
 * @file CONTROLLER: regra de agendamento AG-06 (antecedência e limite por dia), padrão da empresa
 * e exceção por recurso. HTTP fino, atrás da flag `agenda.base`.
 */
import { sendSuccess } from '#shared/http/response.js';

import { recursoIdParamSchema } from '../schemas/recursos.schema.js';
import { definirRegraBodySchema } from '../schemas/regras.schema.js';
import {
  definirRegraDoRecurso,
  definirRegraPadrao,
  listarRegras,
  obterRegraEfetiva,
  removerRegraDoRecursoPorId,
} from '../services/regras.service.js';
import { GESTAO, SO_LEITURA } from './acesso.js';

/**
 * CONTROLLER: regras de agendamento (AG-06).
 *
 * - `GET /agenda/regras`: `{ padrao, padraoDoSistema, porRecurso }`. Qualquer papel.
 * - `PUT /agenda/regras` `{ antecedenciaMinimaMinutos, antecedenciaMaximaDias, limitePorDia }`:
 *   define o padrão da empresa. `null` em máxima e limite = sem limite. Só DONO/MASTER.
 * - `GET /agenda/recursos/:id/regras`: a regra que vale para o recurso e de onde vem (`origem`).
 * - `PUT` e `DELETE /agenda/recursos/:id/regras`: define ou tira a exceção do recurso.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasRegras(app) {
  app.get('/agenda/regras', SO_LEITURA, async (req, reply) => {
    const { tenantId } = req.tenantContext;

    return sendSuccess(reply, await listarRegras(tenantId));
  });

  app.put('/agenda/regras', GESTAO, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const body = definirRegraBodySchema.parse(req.body);

    return sendSuccess(reply, await definirRegraPadrao(tenantId, body));
  });

  app.get('/agenda/recursos/:id/regras', SO_LEITURA, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const { id } = recursoIdParamSchema.parse(req.params);

    return sendSuccess(reply, await obterRegraEfetiva(tenantId, id));
  });

  app.put('/agenda/recursos/:id/regras', GESTAO, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const { id } = recursoIdParamSchema.parse(req.params);
    const body = definirRegraBodySchema.parse(req.body);

    return sendSuccess(reply, await definirRegraDoRecurso(tenantId, id, body));
  });

  app.delete('/agenda/recursos/:id/regras', GESTAO, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const { id } = recursoIdParamSchema.parse(req.params);

    return sendSuccess(reply, await removerRegraDoRecursoPorId(tenantId, id));
  });
}
