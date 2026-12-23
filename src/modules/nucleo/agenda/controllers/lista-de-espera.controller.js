/**
 * @file CONTROLLER: a lista de espera da agenda para a equipe (S3-B02). HTTP fino, atrás da flag
 * `agenda.base`; o módulo agenda contratado já é conferido por `#api/app.js`.
 */
import { sendSuccess } from '#shared/http/response.js';

import {
  entradaIdParamSchema,
  listaDeEsperaQuerySchema,
} from '../schemas/lista-de-espera.schema.js';
import {
  listarListaDeEspera,
  removerDaListaDeEspera,
} from '../services/lista-de-espera.service.js';
import { EQUIPE, SO_LEITURA } from './acesso.js';

/** @param {import('fastify').FastifyRequest} req */
const autorDa = (req) => ({ usuarioId: req.tenantContext.userId, papel: req.tenantContext.role });

/**
 * CONTROLLER:
 *
 * - `GET /agenda/lista-de-espera?estado=&pagina=&porPagina=`: `{ fuso, itens, total, pagina,
 *   porPagina }`, as entradas (padrão: as que aguardam), as mais novas primeiro, com os nomes do
 *   serviço, do profissional, da unidade e da pessoa. Qualquer papel.
 *   Entrada de pessoa que o papel não vê (funil oculto) fica de fora, e removê-la dá 404.
 * - `POST /agenda/lista-de-espera/:id/remover`: tira a entrada da lista (`{ entrada, mudou }`).
 *   DONO, MASTER e OPERADOR.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDaListaDeEspera(app) {
  app.get('/agenda/lista-de-espera', SO_LEITURA, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const filtro = listaDeEsperaQuerySchema.parse(req.query);

    return sendSuccess(reply, await listarListaDeEspera(tenantId, filtro, autorDa(req)));
  });

  app.post('/agenda/lista-de-espera/:id/remover', EQUIPE, async (req, reply) => {
    const { tenantId, userId, role } = req.tenantContext;
    const { id } = entradaIdParamSchema.parse(req.params);

    return sendSuccess(
      reply,
      await removerDaListaDeEspera(tenantId, { entradaId: id, removidaPorId: userId, papel: role }),
    );
  });
}
