/**
 * @file CONTROLLER: leitura da pontuação do lead pela conversa (S2-E06). HTTP fino; as regras
 * (permissão, visibilidade, faixa do tenant) são do service. A configuração dos pesos é do
 * atendimento (`/atendimento/configuracoes/pontuacao`).
 */
import { sendSuccess } from '#shared/http/response.js';

import { leadIdParamSchema } from '../schemas/leads.schema.js';
import { consultaEmLoteQuerySchema } from '../schemas/pontuacao-conversa.schema.js';
import { lerScoreDoLead, lerScoresDosLeads } from '../services/pontuacao-conversa.service.js';

/** @param {{ tenantId: string, userId: string, role: string }} contexto */
const atorDaRota = ({ tenantId, userId, role }) => ({
  tenantId,
  usuarioId: userId,
  papel: /** @type {any} */ (role),
  origem: /** @type {'usuario'} */ ('usuario'),
});

/**
 * - `GET /crm/leads/:id/pontuacao-da-conversa`: a nota, a faixa, a explicação e a tendência da
 *   pessoa, ou `null` (sem conversa pontuada, desligada ou anonimizada). A visibilidade por funil
 *   já é conferida pelo hook das rotas `/crm/leads/:id`.
 * - `GET /crm/pontuacao-da-conversa?leadIds=a,b`: nota e faixa de até 100 pessoas, para a coluna
 *   da lista.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasPontuacaoDaConversa(app) {
  app.get('/crm/leads/:id/pontuacao-da-conversa', async (req, reply) => {
    const { id } = leadIdParamSchema.parse(req.params);

    reply.header('Cache-Control', 'no-store');

    return sendSuccess(
      reply,
      await lerScoreDoLead(atorDaRota(req.tenantContext), { pessoaId: id }),
    );
  });

  app.get('/crm/pontuacao-da-conversa', async (req, reply) => {
    const { leadIds } = consultaEmLoteQuerySchema.parse(req.query);

    reply.header('Cache-Control', 'no-store');

    return sendSuccess(reply, {
      itens: await lerScoresDosLeads(atorDaRota(req.tenantContext), leadIds),
    });
  });
}
