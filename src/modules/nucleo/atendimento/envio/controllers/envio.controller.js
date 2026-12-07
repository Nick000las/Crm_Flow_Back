/**
 * @file Controller HTTP do envio pelo inbox (S1-A02): a pessoa logada manda texto, botões, lista
 * ou mídia numa conversa que ela vê.
 */
import { requireRole } from '#core/auth/rbac.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { ATENDIMENTO_FEATURES, TIPOS_DE_ENVIO } from '#modules/nucleo/atendimento/constants.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';

import { PAPEIS_DO_ENVIO } from '../constants.js';
import { motivoDoErro } from '../motivo-do-erro.js';
import { conversaDoEnvioParamSchema, mensagemDoEnvioBodySchema } from '../schemas/envio.schema.js';
import { enviarMensagem } from '../services/envio.service.js';

/**
 * CONTROLLER: `POST /atendimento/conversas/:conversaId/mensagens`, HTTP fino.
 * DONO e OPERADOR (papel antes da flag), com a flag do inbox
 * (`atendimento.inbox`); módulo e login já vêm do `#api/app.js`. O canal
 * (estado e `atendimento.canal_whatsapp`) é conferido pelo adaptador e, se
 * recusar, a mensagem fica `falhou` com o código.
 *
 * Responde 201 com o estado do envio: a mensagem foi gravada mesmo quando o
 * canal recusou (`envioEstado: 'falhou'`, `erroCodigo`). `erroMotivo` é o texto
 * em português do `erroCodigo` (`motivoDoErro`, S1-A05), ou `null` sem erro.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDeEnvio(app) {
  const opcoes = {
    preHandler: [requireRole(PAPEIS_DO_ENVIO), exigirFeature(ATENDIMENTO_FEATURES.INBOX)],
  };

  app.post('/atendimento/conversas/:conversaId/mensagens', opcoes, async (req, reply) => {
    const { tenantId, userId, role } = req.tenantContext;
    const { conversaId } = conversaDoEnvioParamSchema.parse(req.params);
    const mensagem = mensagemDoEnvioBodySchema.parse(req.body);

    const resultado = await enviarMensagem({
      tenantId,
      conversaId,
      mensagem,
      tipoEnvio: TIPOS_DE_ENVIO.MANUAL,
      usuarioId: userId,
      leitor: { usuarioId: userId, papel: role },
    });

    return sendSuccess(
      reply,
      { ...resultado, erroMotivo: motivoDoErro(resultado.erroCodigo) },
      HTTP_STATUS.CREATED,
    );
  });
}
