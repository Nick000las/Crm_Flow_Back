/**
 * @file CONTROLLER: recursos da agenda (profissional, sala e unidade). HTTP fino, atrás da flag
 * `agenda.base`.
 */
import { HTTP_STATUS } from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';

import {
  criarRecursoBodySchema,
  editarRecursoBodySchema,
  listarRecursosQuerySchema,
  recursoIdParamSchema,
} from '../schemas/recursos.schema.js';
import {
  criarRecurso,
  editarRecurso,
  excluirRecurso,
  listarRecursos,
  obterRecurso,
} from '../services/recursos.service.js';
import { GESTAO, SO_LEITURA } from './acesso.js';

/**
 * CONTROLLER: recursos da agenda.
 *
 * - `GET /agenda/recursos?tipo=&ativo=&busca=&pagina=&porPagina=`: `{ itens, total, pagina,
 *   porPagina }`. Qualquer papel.
 * - `GET /agenda/recursos/:id`: um recurso. Qualquer papel.
 * - `POST`, `PATCH /:id` e `DELETE /:id`: só DONO/MASTER. O tipo não muda depois de criado.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasRecursos(app) {
  app.get('/agenda/recursos', SO_LEITURA, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const filtro = listarRecursosQuerySchema.parse(req.query);

    return sendSuccess(reply, await listarRecursos(tenantId, filtro));
  });

  app.get('/agenda/recursos/:id', SO_LEITURA, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const { id } = recursoIdParamSchema.parse(req.params);

    return sendSuccess(reply, await obterRecurso(tenantId, id));
  });

  app.post('/agenda/recursos', GESTAO, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const body = criarRecursoBodySchema.parse(req.body);

    return sendSuccess(reply, await criarRecurso(tenantId, body), HTTP_STATUS.CREATED);
  });

  app.patch('/agenda/recursos/:id', GESTAO, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const { id } = recursoIdParamSchema.parse(req.params);
    const body = editarRecursoBodySchema.parse(req.body);

    return sendSuccess(reply, await editarRecurso(tenantId, id, body));
  });

  app.delete('/agenda/recursos/:id', GESTAO, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const { id } = recursoIdParamSchema.parse(req.params);

    return sendSuccess(reply, await excluirRecurso(tenantId, id));
  });
}
