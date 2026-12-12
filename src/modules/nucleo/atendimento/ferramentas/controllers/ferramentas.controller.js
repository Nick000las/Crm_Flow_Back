/**
 * @file Controller HTTP das ferramentas do bot (S2-A01, C13): a liberação por tenant (dono) e as
 * sugestões da conversa (lista, aprovar, rejeitar) no inbox.
 */
import { requireRole } from '#core/auth/rbac.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { ATENDIMENTO_FEATURES } from '#modules/nucleo/atendimento/constants.js';
import { PAPEIS_DO_INBOX } from '#modules/nucleo/atendimento/inbox/constants.js';
import { sendSuccess } from '#shared/http/response.js';

import { PAPEIS_QUE_CONFIGURAM, PAPEIS_QUE_LEEM_A_CONFIGURACAO } from '../constants.js';
import {
  autonomiaBodySchema,
  chamadaParamSchema,
  conversaParamSchema,
  ferramentaParamSchema,
  semCorpoSchema,
} from '../schemas/ferramentas.schema.js';
import { aprovarChamada, listarChamadas, rejeitarChamada } from '../services/aprovacao.service.js';
import {
  definirAutonomiaDaFerramenta,
  listarConfiguracaoDeFerramentas,
} from '../services/configuracao.service.js';

/**
 * CONTROLLER (papel conferido antes da flag):
 *
 * - `GET /atendimento/configuracao/ferramentas` (DONO e MASTER, `atendimento.ia`)
 * - `PUT /atendimento/configuracao/ferramentas/:nome` com `{ autonomia }` (só DONO)
 * - `GET /atendimento/conversas/:conversaId/ferramentas` (equipe do inbox, `atendimento.inbox`)
 * - `POST /atendimento/conversas/:conversaId/ferramentas/:chamadaId/aprovar` e `/rejeitar`
 *   (DONO e OPERADOR; o MASTER leva 403 no service)
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDasFerramentas(app) {
  const leitura = {
    preHandler: [
      requireRole([...PAPEIS_QUE_LEEM_A_CONFIGURACAO]),
      exigirFeature(ATENDIMENTO_FEATURES.IA),
    ],
  };
  const escrita = {
    preHandler: [requireRole([...PAPEIS_QUE_CONFIGURAM]), exigirFeature(ATENDIMENTO_FEATURES.IA)],
  };
  const inbox = {
    preHandler: [requireRole([...PAPEIS_DO_INBOX]), exigirFeature(ATENDIMENTO_FEATURES.INBOX)],
  };
  const config = '/atendimento/configuracao/ferramentas';
  const daConversa = '/atendimento/conversas/:conversaId/ferramentas';

  app.get(config, leitura, async (req, reply) =>
    sendSuccess(reply, await listarConfiguracaoDeFerramentas(req.tenantContext.tenantId)),
  );

  app.put(`${config}/:nome`, escrita, async (req, reply) => {
    const { tenantId, userId } = req.tenantContext;
    const { nome } = ferramentaParamSchema.parse(req.params);
    const { autonomia } = autonomiaBodySchema.parse(req.body);

    return sendSuccess(
      reply,
      await definirAutonomiaDaFerramenta(tenantId, nome, { autonomia, usuarioId: userId }),
    );
  });

  app.get(daConversa, inbox, async (req, reply) => {
    const { conversaId } = conversaParamSchema.parse(req.params);

    return sendSuccess(reply, await listarChamadas(leitorDaRequisicao(req), conversaId));
  });

  app.post(`${daConversa}/:chamadaId/aprovar`, inbox, async (req, reply) => {
    const { conversaId, chamadaId } = chamadaParamSchema.parse(req.params);

    semCorpoSchema.parse(req.body ?? {});

    return sendSuccess(reply, await aprovarChamada(leitorDaRequisicao(req), conversaId, chamadaId));
  });

  app.post(`${daConversa}/:chamadaId/rejeitar`, inbox, async (req, reply) => {
    const { conversaId, chamadaId } = chamadaParamSchema.parse(req.params);

    semCorpoSchema.parse(req.body ?? {});

    return sendSuccess(
      reply,
      await rejeitarChamada(leitorDaRequisicao(req), conversaId, chamadaId),
    );
  });
}

/** @param {import('fastify').FastifyRequest} req */
function leitorDaRequisicao(req) {
  const { tenantId, userId, role } = req.tenantContext;

  return { tenantId, userId, role };
}
