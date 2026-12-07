/**
 * @file Controller HTTP da leitura pelo inbox (S1-A06): a pessoa logada abre a conversa e a última
 * mensagem recebida vira "lida" no WhatsApp do cliente.
 */
import { requireRole } from '#core/auth/rbac.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { ATENDIMENTO_FEATURES } from '#modules/nucleo/atendimento/constants.js';
import { sendSuccess } from '#shared/http/response.js';

import { PAPEIS_DO_ENVIO } from '../constants.js';
import { conversaDoEnvioParamSchema } from '../schemas/envio.schema.js';
import { marcarConversaComoLida } from '../services/leitura.service.js';

/**
 * CONTROLLER: `POST /atendimento/conversas/:conversaId/lida`, HTTP fino. DONO e OPERADOR, com a
 * flag do inbox (`atendimento.inbox`); a visibilidade da conversa é conferida no serviço.
 *
 * Responde 200 com `{ marcada, motivo? }`. Falha do canal não vira erro HTTP: a leitura é um
 * aviso, não uma ação da pessoa.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDaLeitura(app) {
  const opcoes = {
    preHandler: [requireRole(PAPEIS_DO_ENVIO), exigirFeature(ATENDIMENTO_FEATURES.INBOX)],
  };

  app.post('/atendimento/conversas/:conversaId/lida', opcoes, async (req, reply) => {
    const { tenantId, userId, role } = req.tenantContext;
    const { conversaId } = conversaDoEnvioParamSchema.parse(req.params);

    const resultado = await marcarConversaComoLida({
      tenantId,
      conversaId,
      ator: { usuarioId: userId, papel: role },
    });

    return sendSuccess(reply, resultado);
  });
}
