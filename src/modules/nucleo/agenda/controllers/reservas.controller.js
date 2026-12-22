/**
 * @file CONTROLLER: reservas da equipe na ficha da pessoa (S2-B08). HTTP fino sobre o C14, atrás
 * da flag `agenda.base`; o módulo agenda contratado já é conferido por `#api/app.js`. Pessoa
 * inexistente ou oculta ao papel é 404.
 */
import { HTTP_STATUS } from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';

import {
  agendarBodySchema,
  cancelarBodySchema,
  oportunidadeIdParamSchema,
  pessoaIdParamSchema,
  remarcarBodySchema,
  reservaIdParamSchema,
  reservasDaPessoaQuerySchema,
} from '../schemas/reservas.schema.js';
import {
  agendarPelaEquipe,
  cancelarPelaEquipe,
  listarReservasDaOportunidade,
  listarReservasDaPessoa,
  remarcarPelaEquipe,
} from '../services/reservas-da-equipe.service.js';
import { EQUIPE, SO_LEITURA } from './acesso.js';

/** @param {import('fastify').FastifyRequest} req */
const autorDa = (req) => ({ usuarioId: req.tenantContext.userId, papel: req.tenantContext.role });

/**
 * CONTROLLER: reservas pela equipe.
 *
 * - `GET /agenda/pessoas/:pessoaId/reservas?limite=`: `{ fuso, proximas, passadas }`, cada reserva
 *   com `recursoNome` e `servicoNome`. Qualquer papel.
 * - `GET /agenda/oportunidades/:oportunidadeId/reservas?limite=`: o mesmo formato, só com as
 *   reservas vinculadas ao negócio (S3-A02). Qualquer papel; negócio oculto ao papel é 404.
 * - `POST /agenda/reservas` `{ pessoaId, recursoId, servicoId, inicio, oportunidadeId?,
 *   chaveDeIdempotencia? }`:
 *   reserva confirmada pela equipe (201; 200 se a chave repetiu). DONO, MASTER e OPERADOR.
 * - `POST /agenda/reservas/:id/cancelar` `{ motivo?: 'cliente' | 'equipe' }`: cancela (padrão `equipe`).
 * - `POST /agenda/reservas/:id/remarcar` `{ inicio }`: muda o início no mesmo recurso.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasReservas(app) {
  app.get('/agenda/pessoas/:pessoaId/reservas', SO_LEITURA, async (req, reply) => {
    const { tenantId, role } = req.tenantContext;
    const { pessoaId } = pessoaIdParamSchema.parse(req.params);
    const { limite } = reservasDaPessoaQuerySchema.parse(req.query);

    return sendSuccess(
      reply,
      await listarReservasDaPessoa(tenantId, pessoaId, { papel: role, limite }),
    );
  });

  app.get('/agenda/oportunidades/:oportunidadeId/reservas', SO_LEITURA, async (req, reply) => {
    const { tenantId, role } = req.tenantContext;
    const { oportunidadeId } = oportunidadeIdParamSchema.parse(req.params);
    const { limite } = reservasDaPessoaQuerySchema.parse(req.query);

    return sendSuccess(
      reply,
      await listarReservasDaOportunidade(tenantId, oportunidadeId, { papel: role, limite }),
    );
  });

  app.post('/agenda/reservas', EQUIPE, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const body = agendarBodySchema.parse(req.body);
    const resultado = await agendarPelaEquipe(tenantId, body, autorDa(req));

    return sendSuccess(reply, resultado, resultado.criada ? HTTP_STATUS.CREATED : HTTP_STATUS.OK);
  });

  app.post('/agenda/reservas/:id/cancelar', EQUIPE, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const { id } = reservaIdParamSchema.parse(req.params);
    const { motivo } = cancelarBodySchema.parse(req.body ?? {});
    const opcoes = motivo ? [{ motivo }] : [];

    return sendSuccess(reply, await cancelarPelaEquipe(tenantId, id, autorDa(req), ...opcoes));
  });

  app.post('/agenda/reservas/:id/remarcar', EQUIPE, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const { id } = reservaIdParamSchema.parse(req.params);
    const body = remarcarBodySchema.parse(req.body);

    return sendSuccess(reply, await remarcarPelaEquipe(tenantId, id, body, autorDa(req)));
  });
}
