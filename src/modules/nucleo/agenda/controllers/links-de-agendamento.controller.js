/**
 * @file CONTROLLER: a tela do dono para o link público de autoagendamento (S3-B01). HTTP fino,
 * atrás da flag `agenda.base` e só para DONO e MASTER (o endereço do link só sai para eles).
 */
import { HTTP_STATUS } from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';

import { ligarLinkBodySchema, linkIdParamSchema } from '../schemas/links-de-agendamento.schema.js';
import {
  desligarLinkDeAgendamento,
  ligarLinkDeAgendamento,
  listarLinksDeAgendamento,
  revogarLinkDeAgendamento,
} from '../services/links-de-agendamento.service.js';
import { GESTAO } from './acesso.js';

/**
 * CONTROLLER: links de autoagendamento.
 *
 * - `GET /agenda/links-de-agendamento`: `{ itens: [{ id, escopo, recurso, ligado, url }] }`.
 * - `POST /agenda/links-de-agendamento` `{ escopo, recursoId? }`: liga o link do escopo (201 se
 *   criou, 200 se religou o mesmo endereço). 503 sem a chave do ambiente.
 * - `POST /agenda/links-de-agendamento/:id/desligar`: desliga sem trocar o endereço.
 * - `DELETE /agenda/links-de-agendamento/:id`: revoga para sempre.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasLinksDeAgendamento(app) {
  app.get('/agenda/links-de-agendamento', GESTAO, async (req, reply) =>
    sendSuccess(reply, await listarLinksDeAgendamento(req.tenantContext.tenantId)),
  );

  app.post('/agenda/links-de-agendamento', GESTAO, async (req, reply) => {
    const { tenantId, userId } = req.tenantContext;
    const corpo = ligarLinkBodySchema.parse(req.body ?? {});
    const { link, criado } = await ligarLinkDeAgendamento(tenantId, corpo, userId ?? null);

    return sendSuccess(reply, link, criado ? HTTP_STATUS.CREATED : HTTP_STATUS.OK);
  });

  app.post('/agenda/links-de-agendamento/:id/desligar', GESTAO, async (req, reply) => {
    const { id } = linkIdParamSchema.parse(req.params);
    const { link } = await desligarLinkDeAgendamento(req.tenantContext.tenantId, id);

    return sendSuccess(reply, link);
  });

  app.delete('/agenda/links-de-agendamento/:id', GESTAO, async (req, reply) => {
    const { tenantId, userId } = req.tenantContext;
    const { id } = linkIdParamSchema.parse(req.params);

    return sendSuccess(reply, await revogarLinkDeAgendamento(tenantId, id, userId ?? null));
  });
}
