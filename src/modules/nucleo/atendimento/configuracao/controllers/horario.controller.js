/**
 * @file Controller HTTP do horário de atendimento e dos feriados (S1-G05).
 */
import { requireRole } from '#core/auth/rbac.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { ATENDIMENTO_FEATURES } from '#modules/nucleo/atendimento/constants.js';
import { ROLES } from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';

import { feriadosBodySchema, horarioBodySchema } from '../schemas/horario.schema.js';
import {
  definirFeriados,
  definirHorarioSemanal,
  obterHorarioParaEdicao,
} from '../services/horario.service.js';

/**
 * CONTROLLER: só DONO, com a flag `atendimento.ia`. Todas as respostas trazem o horário
 * inteiro (fuso, semana, feriados e limites), para a tela atualizar de uma vez.
 *
 * - `GET /atendimento/configuracao/horario`: leitura.
 * - `PUT /atendimento/configuracao/horario` com `{ semana }`: troca o horário semanal.
 * - `PUT /atendimento/configuracao/horario/feriados` com `{ feriados }`: troca os feriados.
 *
 * O fuso é o da empresa (`tenants.fuso_horario`), somente leitura aqui (D-C11-5).
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDoHorario(app) {
  const opcoes = {
    preHandler: [requireRole([ROLES.DONO]), exigirFeature(ATENDIMENTO_FEATURES.IA)],
  };
  const url = '/atendimento/configuracao/horario';

  app.get(url, opcoes, async (req, reply) =>
    sendSuccess(reply, await obterHorarioParaEdicao(req.tenantContext.tenantId)),
  );

  app.put(url, opcoes, async (req, reply) =>
    sendSuccess(
      reply,
      await definirHorarioSemanal(req.tenantContext.tenantId, horarioBodySchema.parse(req.body)),
    ),
  );

  app.put(`${url}/feriados`, opcoes, async (req, reply) =>
    sendSuccess(
      reply,
      await definirFeriados(req.tenantContext.tenantId, feriadosBodySchema.parse(req.body)),
    ),
  );
}
