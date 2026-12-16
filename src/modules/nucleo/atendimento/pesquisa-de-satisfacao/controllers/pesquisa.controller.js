/**
 * @file Controller HTTP da pesquisa de satisfação (S2-F04): a configuração e o resumo do período
 * (só DONO, em Atendimento → Configurações) e a nota da conversa (painel da conversa).
 */
import { requireRole } from '#core/auth/rbac.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { ATENDIMENTO_FEATURES } from '#modules/nucleo/atendimento/constants.js';
import { sendSuccess } from '#shared/http/response.js';

import { PAPEIS_DA_PESQUISA } from '../constants.js';
import {
  conversaDaPesquisaParamSchema,
  resumoDaPesquisaQuerySchema,
  salvarPesquisaBodySchema,
} from '../schemas/pesquisa.schema.js';
import {
  obterConfiguracaoDaPesquisa,
  obterPesquisaDaConversa,
  resumoDaPesquisa,
  salvarConfiguracaoDaPesquisa,
} from '../services/pesquisa.service.js';

const ROTA = '/atendimento/configuracoes/pesquisa-de-satisfacao';

/**
 * CONTROLLER (papel conferido antes da flag `atendimento.inbox`):
 *
 * - `GET ${ROTA}` (só DONO): liga/desliga, texto, origem do valor e versão.
 * - `PUT ${ROTA}` (só DONO) `{ ativo, texto, versaoAtual? }`: grava versão nova (S2-A18).
 * - `GET ${ROTA}/resumo?dias=7|30|90` (só DONO): enviadas, respondidas, média e notas.
 * - `GET /atendimento/conversas/:conversaId/pesquisa-de-satisfacao` (DONO e OPERADOR que vê a
 *   conversa): a pesquisa da conversa, ou `null`.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDaPesquisa(app) {
  const dono = {
    preHandler: [
      requireRole([...PAPEIS_DA_PESQUISA.CONFIGURAR]),
      exigirFeature(ATENDIMENTO_FEATURES.INBOX),
    ],
  };
  const equipe = {
    preHandler: [
      requireRole([...PAPEIS_DA_PESQUISA.VER_NOTA]),
      exigirFeature(ATENDIMENTO_FEATURES.INBOX),
    ],
  };

  app.get(ROTA, dono, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');

    return sendSuccess(reply, await obterConfiguracaoDaPesquisa(req.tenantContext.tenantId));
  });

  app.put(ROTA, dono, async (req, reply) => {
    const corpo = salvarPesquisaBodySchema.parse(req.body);
    const { tenantId, userId, role } = req.tenantContext;
    const salvo = await salvarConfiguracaoDaPesquisa(
      { tenantId, usuarioId: userId, papel: role, origem: 'usuario' },
      corpo,
    );

    // Só a versão e o liga/desliga: o texto é do negócio do cliente.
    req.log.info({ versao: salvo.versao, ativo: salvo.ativo }, 'Pesquisa de satisfação salva');

    return sendSuccess(reply, salvo);
  });

  app.get(`${ROTA}/resumo`, dono, async (req, reply) => {
    const { dias } = resumoDaPesquisaQuerySchema.parse(req.query ?? {});

    reply.header('Cache-Control', 'no-store');

    return sendSuccess(reply, await resumoDaPesquisa(req.tenantContext.tenantId, { dias }));
  });

  app.get(
    '/atendimento/conversas/:conversaId/pesquisa-de-satisfacao',
    equipe,
    async (req, reply) => {
      const { tenantId, userId, role } = req.tenantContext;
      const { conversaId } = conversaDaPesquisaParamSchema.parse(req.params);

      reply.header('Cache-Control', 'no-store');

      return sendSuccess(
        reply,
        await obterPesquisaDaConversa({
          tenantId,
          conversaId,
          leitor: { usuarioId: userId, papel: role },
        }),
      );
    },
  );
}
