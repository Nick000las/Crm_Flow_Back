/**
 * @file CONTROLLER: serviços da agenda e os recursos que os atendem. HTTP fino, atrás da flag
 * `agenda.base`.
 */
import { HTTP_STATUS } from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';

import {
  criarServicoBodySchema,
  definirRecursosDoServicoBodySchema,
  editarServicoBodySchema,
  listarServicosQuerySchema,
  servicoIdParamSchema,
} from '../schemas/servicos.schema.js';
import {
  criarServico,
  definirRecursosDoServico,
  editarServico,
  excluirServico,
  listarServicos,
  obterServico,
} from '../services/servicos.service.js';
import { GESTAO, SO_LEITURA } from './acesso.js';

/**
 * CONTROLLER: serviços da agenda.
 *
 * - `GET /agenda/servicos?ativo=&busca=&recursoId=&pagina=&porPagina=`: `{ itens, total, pagina,
 *   porPagina }`, cada serviço com `recursoIds`. Qualquer papel.
 * - `GET /agenda/servicos/:id`: um serviço. Qualquer papel.
 * - `POST`, `PATCH /:id` e `DELETE /:id`: só DONO/MASTER.
 * - `PUT /agenda/servicos/:id/recursos` `{ recursoIds }`: troca quem atende. Só DONO/MASTER.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasServicos(app) {
  app.get('/agenda/servicos', SO_LEITURA, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const filtro = listarServicosQuerySchema.parse(req.query);

    return sendSuccess(reply, await listarServicos(tenantId, filtro));
  });

  app.get('/agenda/servicos/:id', SO_LEITURA, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const { id } = servicoIdParamSchema.parse(req.params);

    return sendSuccess(reply, await obterServico(tenantId, id));
  });

  app.post('/agenda/servicos', GESTAO, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const body = criarServicoBodySchema.parse(req.body);

    return sendSuccess(reply, await criarServico(tenantId, body), HTTP_STATUS.CREATED);
  });

  app.patch('/agenda/servicos/:id', GESTAO, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const { id } = servicoIdParamSchema.parse(req.params);
    const body = editarServicoBodySchema.parse(req.body);

    return sendSuccess(reply, await editarServico(tenantId, id, body));
  });

  app.delete('/agenda/servicos/:id', GESTAO, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const { id } = servicoIdParamSchema.parse(req.params);

    return sendSuccess(reply, await excluirServico(tenantId, id));
  });

  app.put('/agenda/servicos/:id/recursos', GESTAO, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const { id } = servicoIdParamSchema.parse(req.params);
    const { recursoIds } = definirRecursosDoServicoBodySchema.parse(req.body);

    return sendSuccess(reply, await definirRecursosDoServico(tenantId, id, recursoIds));
  });
}
