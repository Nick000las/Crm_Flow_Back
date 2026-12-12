/**
 * @file Controller HTTP do envio de formulário pela conversa (S2-E02): a pessoa logada (DONO ou
 * OPERADOR) envia a anamnese ao cliente e vê a situação de cada envio da conversa.
 */
import { requireRole } from '#core/auth/rbac.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { ATENDIMENTO_FEATURES } from '#modules/nucleo/atendimento/constants.js';
import { PAPEIS_DO_ENVIO } from '#modules/nucleo/atendimento/envio/constants.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';

import {
  conversaDoFormularioParamSchema,
  enviarFormularioBodySchema,
} from '../schemas/formularios-da-conversa.schema.js';
import {
  enviarFormularioPelaConversa,
  listarFormulariosDaConversa,
} from '../services/formularios-da-conversa.service.js';

/**
 * CONTROLLER: `POST` e `GET /atendimento/conversas/:conversaId/formularios`, HTTP fino. DONO e
 * OPERADOR, com a flag do inbox; a flag `crm.formularios` e o acesso à pessoa são conferidos
 * pelo CRM (C3). O envio responde 201 quando é novo e 200 quando reaproveita o de 10 min.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDeFormulariosDaConversa(app) {
  const opcoes = {
    preHandler: [requireRole(PAPEIS_DO_ENVIO), exigirFeature(ATENDIMENTO_FEATURES.INBOX)],
  };

  app.post('/atendimento/conversas/:conversaId/formularios', opcoes, async (req, reply) => {
    const { tenantId, userId, role } = req.tenantContext;
    const { conversaId } = conversaDoFormularioParamSchema.parse(req.params);
    const { formularioId } = enviarFormularioBodySchema.parse(req.body);

    const resultado = await enviarFormularioPelaConversa({
      tenantId,
      conversaId,
      formularioId,
      leitor: { usuarioId: userId, papel: role },
    });

    return sendSuccess(
      reply,
      resultado,
      resultado.reaproveitado ? HTTP_STATUS.OK : HTTP_STATUS.CREATED,
    );
  });

  app.get('/atendimento/conversas/:conversaId/formularios', opcoes, async (req, reply) => {
    const { tenantId, userId, role } = req.tenantContext;
    const { conversaId } = conversaDoFormularioParamSchema.parse(req.params);

    return sendSuccess(
      reply,
      await listarFormulariosDaConversa({
        tenantId,
        conversaId,
        leitor: { usuarioId: userId, papel: role },
      }),
    );
  });
}
