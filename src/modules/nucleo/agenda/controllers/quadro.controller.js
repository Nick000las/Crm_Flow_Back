/**
 * @file CONTROLLER: leitura da tela da agenda (S2-B03). HTTP fino, atrás da flag `agenda.base`;
 * o módulo agenda contratado já é conferido por `#api/app.js`. Qualquer papel do tenant lê.
 */
import { sendSuccess } from '#shared/http/response.js';

import { quadroQuerySchema, reservasDoPeriodoQuerySchema } from '../schemas/quadro.schema.js';
import { listarReservasDoPeriodo, montarQuadro } from '../services/quadro.service.js';
import { SO_LEITURA } from './acesso.js';

/** @param {import('fastify').FastifyRequest} req */
const autorDa = (req) => ({ usuarioId: req.tenantContext.userId, papel: req.tenantContext.role });

/**
 * CONTROLLER: a agenda por período e recurso.
 *
 * - `GET /agenda/reservas?de=&ate=&recursoId=`: `{ fuso, de, ate, itens, truncado }`, as reservas
 *   (todos os estados) que tocam `[de, ate)`, de até 31 dias, por início, recurso e id. `de` e
 *   `ate` são `AAAA-MM-DD` (dia local do tenant) ou ISO com fuso. Cada item traz `recursoNome`,
 *   `servicoNome` e `pessoaNome` (só o nome exibível).
 * - `GET /agenda/quadro?data=&dias=&recursoId=`: `{ fuso, dias, recursos, reservas, truncado }`
 *   para a grade: dias com o início e o fim de cada um no fuso, recursos ativos com expediente e
 *   bloqueios aplicáveis, e as reservas da janela (`dias` de 1 a 31).
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDoQuadro(app) {
  app.get('/agenda/reservas', SO_LEITURA, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const pedido = reservasDoPeriodoQuerySchema.parse(req.query);

    return sendSuccess(reply, await listarReservasDoPeriodo(tenantId, pedido, autorDa(req)));
  });

  app.get('/agenda/quadro', SO_LEITURA, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const pedido = quadroQuerySchema.parse(req.query);

    return sendSuccess(reply, await montarQuadro(tenantId, pedido, autorDa(req)));
  });
}
