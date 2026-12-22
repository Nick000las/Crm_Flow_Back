/**
 * @file Controller HTTP das perguntas sem resposta (S2-C06): lista e decisão do dono. Só o DONO,
 * com a flag `atendimento.ia` (papel conferido antes da flag), como o resto da base.
 */
import { requireRole } from '#core/auth/rbac.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { ATENDIMENTO_FEATURES } from '#modules/nucleo/atendimento/constants.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';

import { PAPEIS_DAS_LACUNAS, SITUACOES_DA_LACUNA, URL_BASE_DAS_LACUNAS } from '../constants.js';
import {
  documentoDaLacunaSchema,
  lacunaParamSchema,
  listaDeLacunasSchema,
} from '../schemas/lacunas.schema.js';
import {
  criarDocumentoDaLacuna,
  decidirLacunaDoDono,
  listarLacunas,
} from '../services/lacunas.service.js';

/**
 * CONTROLLER (base `/atendimento/conhecimento/lacunas`):
 *
 * - `GET /?situacao=aberta|ignorada|resolvida`: a lista ordenada e o resumo
 * - `POST /:id/ignorar`: some da lista e não volta para aquele assunto
 * - `POST /:id/resolver`: "já respondido" (volta à lista se o assunto reaparecer)
 * - `POST /:id/reabrir`: desfaz uma das duas
 * - `POST /:id/documento` `{ titulo, texto, validoAte? }`: a resposta vira documento (S3-F08)
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDasLacunas(app) {
  const doDono = {
    preHandler: [requireRole([...PAPEIS_DAS_LACUNAS]), exigirFeature(ATENDIMENTO_FEATURES.IA)],
  };
  const base = URL_BASE_DAS_LACUNAS;

  app.get(base, doDono, async (req, reply) => {
    const { situacao } = listaDeLacunasSchema.parse(req.query);

    return sendSuccess(reply, await listarLacunas(req.tenantContext.tenantId, { situacao }));
  });

  app.post(`${base}/:id/documento`, doDono, async (req, reply) => {
    const { id } = lacunaParamSchema.parse(req.params);
    const conteudo = documentoDaLacunaSchema.parse(req.body);
    const { tenantId, userId } = req.tenantContext;

    return sendSuccess(
      reply,
      await criarDocumentoDaLacuna(tenantId, id, { ...conteudo, usuarioId: userId ?? null }),
      HTTP_STATUS.CREATED,
    );
  });

  /** @type {[string, string][]} */
  const acoes = [
    ['ignorar', SITUACOES_DA_LACUNA.IGNORADA],
    ['resolver', SITUACOES_DA_LACUNA.RESOLVIDA],
    ['reabrir', SITUACOES_DA_LACUNA.ABERTA],
  ];

  for (const [acao, situacao] of acoes) {
    app.post(`${base}/:id/${acao}`, doDono, async (req, reply) => {
      const { id } = lacunaParamSchema.parse(req.params);
      const { tenantId, userId } = req.tenantContext;

      return sendSuccess(
        reply,
        await decidirLacunaDoDono(tenantId, id, { situacao, usuarioId: userId ?? null }),
      );
    });
  }
}
