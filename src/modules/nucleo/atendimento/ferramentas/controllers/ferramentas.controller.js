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
  historicoQuerySchema,
  metricasQuerySchema,
  observacaoBodySchema,
  rejeitarBodySchema,
  semCorpoSchema,
} from '../schemas/ferramentas.schema.js';
import {
  aprovarChamada,
  listarChamadas,
  metricasDeAprovacaoPorAcao,
  rejeitarChamada,
} from '../services/aprovacao.service.js';
import {
  definirAutonomiaDaFerramenta,
  definirModoObservacao,
  definirTetoDeDesconto,
  listarConfiguracaoDeFerramentas,
  listarHistoricoDaAutonomia,
} from '../services/configuracao.service.js';

/**
 * CONTROLLER (papel conferido antes da flag):
 *
 * - `GET /atendimento/configuracao/ferramentas` (DONO e MASTER, `atendimento.ia`)
 * - `PUT /atendimento/configuracao/ferramentas/:nome` com `{ autonomia }` (só DONO)
 * - `GET /atendimento/configuracao/ferramentas/historico?limite=` (DONO e MASTER, S2-A08)
 * - `GET /atendimento/configuracao/ferramentas/metricas?dias=` (DONO e MASTER, S2-A15): taxa de
 *   aprovação sem edição por ação, janela de 30 dias por padrão
 * - `PUT /atendimento/configuracao/observacao` com `{ ligado }` (só DONO, S2-A08)
 * - `PUT /atendimento/configuracao/teto-desconto` com `{ percentualMaximo, porProduto? }` (só
 *   DONO, S2-A10; o esquema da chave valida)
 * - `GET /atendimento/conversas/:conversaId/ferramentas` (equipe do inbox, `atendimento.inbox`)
 * - `POST /atendimento/conversas/:conversaId/ferramentas/:chamadaId/aprovar` e `/rejeitar`
 *   (DONO e OPERADOR; o MASTER leva 403 no service); `rejeitar` aceita `{ motivo?, texto? }` (S2-A15)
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

  // Antes de `/:nome`: "historico" não é nome de ferramenta.
  app.get(`${config}/historico`, leitura, async (req, reply) => {
    const { limite } = historicoQuerySchema.parse(req.query ?? {});

    return sendSuccess(
      reply,
      await listarHistoricoDaAutonomia(req.tenantContext.tenantId, { limite }),
    );
  });

  app.get(`${config}/metricas`, leitura, async (req, reply) => {
    const { dias } = metricasQuerySchema.parse(req.query ?? {});

    return sendSuccess(
      reply,
      await metricasDeAprovacaoPorAcao(req.tenantContext.tenantId, { dias }),
    );
  });

  app.put('/atendimento/configuracao/observacao', escrita, async (req, reply) => {
    const valor = observacaoBodySchema.parse(req.body);

    return sendSuccess(reply, await definirModoObservacao(atorDoDono(req), valor));
  });

  app.put('/atendimento/configuracao/teto-desconto', escrita, async (req, reply) =>
    sendSuccess(reply, await definirTetoDeDesconto(atorDoDono(req), req.body)),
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

    const corpo = rejeitarBodySchema.parse(req.body ?? {});

    return sendSuccess(
      reply,
      await rejeitarChamada(leitorDaRequisicao(req), conversaId, chamadaId, corpo),
    );
  });
}

/**
 * O dono que grava a configuração (S2-A18 confere o papel de novo).
 *
 * @param {import('fastify').FastifyRequest} req
 * @returns {import('../services/configuracao.service.js').AtorDoDono}
 */
function atorDoDono(req) {
  const { tenantId, userId, role } = req.tenantContext;

  return { tenantId, usuarioId: userId, papel: role, origem: 'usuario' };
}

/** @param {import('fastify').FastifyRequest} req */
function leitorDaRequisicao(req) {
  const { tenantId, userId, role } = req.tenantContext;

  return { tenantId, userId, role };
}
