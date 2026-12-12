/**
 * @file CONTROLLER: bloqueios da agenda (férias, feriados e pontuais). HTTP fino, atrás da flag
 * `agenda.base`.
 */
import { HTTP_STATUS } from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';

import {
  bloqueioIdParamSchema,
  criarBloqueioBodySchema,
  editarBloqueioBodySchema,
  listarBloqueiosQuerySchema,
} from '../schemas/bloqueios.schema.js';
import {
  criarBloqueio,
  editarBloqueio,
  excluirBloqueio,
  listarBloqueios,
  obterBloqueio,
} from '../services/bloqueios.service.js';
import { GESTAO, SO_LEITURA } from './acesso.js';

/**
 * CONTROLLER: bloqueios da agenda.
 *
 * - `GET /agenda/bloqueios?recursoId=&tipo=&de=&ate=&pagina=&porPagina=`: `{ itens, total, pagina,
 *   porPagina }`, do mais recente ao mais antigo. Qualquer papel.
 * - `GET /agenda/bloqueios/:id`: um bloqueio. Qualquer papel.
 * - `POST`, `PATCH /:id` e `DELETE /:id`: só DONO/MASTER. `recursoId: null` = a empresa inteira.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasBloqueios(app) {
  app.get('/agenda/bloqueios', SO_LEITURA, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const filtro = listarBloqueiosQuerySchema.parse(req.query);

    return sendSuccess(reply, await listarBloqueios(tenantId, filtro));
  });

  app.get('/agenda/bloqueios/:id', SO_LEITURA, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const { id } = bloqueioIdParamSchema.parse(req.params);

    return sendSuccess(reply, await obterBloqueio(tenantId, id));
  });

  app.post('/agenda/bloqueios', GESTAO, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const body = criarBloqueioBodySchema.parse(req.body);

    return sendSuccess(reply, await criarBloqueio(tenantId, body), HTTP_STATUS.CREATED);
  });

  app.patch('/agenda/bloqueios/:id', GESTAO, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const { id } = bloqueioIdParamSchema.parse(req.params);
    const body = editarBloqueioBodySchema.parse(req.body);

    return sendSuccess(reply, await editarBloqueio(tenantId, id, body));
  });

  app.delete('/agenda/bloqueios/:id', GESTAO, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const { id } = bloqueioIdParamSchema.parse(req.params);

    return sendSuccess(reply, await excluirBloqueio(tenantId, id));
  });
}
