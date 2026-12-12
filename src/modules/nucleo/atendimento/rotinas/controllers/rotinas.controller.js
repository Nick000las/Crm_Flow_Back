/**
 * @file Controller HTTP das rotinas do bot (S2-A02, RESP-05): lista, detalhe, criação, edição,
 * ativar e desativar, exclusão, histórico e prévia do que o bot recebe. Só o DONO, com a flag
 * `atendimento.ia` (papel conferido antes da flag, como as rotas vizinhas da configuração).
 */
import { requireRole } from '#core/auth/rbac.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { ATENDIMENTO_FEATURES } from '#modules/nucleo/atendimento/constants.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';

import { PAPEIS_DAS_ROTINAS } from '../constants.js';
import { listarModelosDeRotina } from '../modelos.js';
import {
  ativaSchema,
  criarRotinaSchema,
  editarRotinaSchema,
  modelosQuerySchema,
  previaSchema,
  rotinaParamSchema,
} from '../schemas/rotinas.schema.js';
import {
  apagarRotinaDoTenant,
  criarRotina,
  definirAtivaDaRotina,
  editarRotina,
  listarRotinasDoTenant,
  listarVersoesDaRotina,
  obterRotina,
  previaDaRotina,
} from '../services/rotinas.service.js';

/**
 * CONTROLLER:
 *
 * - `GET /atendimento/configuracao/rotinas` e `GET .../:id`
 * - `POST /atendimento/configuracao/rotinas` (201) e `PUT .../:id` (com `versao`)
 * - `PUT .../:id/ativa` com `{ ativa }`, `DELETE .../:id`, `GET .../:id/versoes`
 * - `POST /atendimento/configuracao/rotinas/previa`
 * - `GET /atendimento/configuracao/rotinas/modelos?segmento=`: os exemplos prontos (S2-A11, A13), só
 *   leitura; `segmento` = `generico` | `clinica` | `tatuagem`
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDasRotinas(app) {
  const doDono = {
    preHandler: [requireRole([...PAPEIS_DAS_ROTINAS]), exigirFeature(ATENDIMENTO_FEATURES.IA)],
  };
  const base = '/atendimento/configuracao/rotinas';

  app.get(base, doDono, async (req, reply) =>
    sendSuccess(reply, await listarRotinasDoTenant(req.tenantContext.tenantId)),
  );

  // Só leitura, sem tenant: os textos dos exemplos moram aqui (o front não os duplica).
  app.get(`${base}/modelos`, doDono, async (req, reply) => {
    const { segmento } = modelosQuerySchema.parse(req.query ?? {});

    return sendSuccess(reply, { itens: listarModelosDeRotina(segmento) });
  });

  app.post(`${base}/previa`, doDono, async (req, reply) => {
    const rascunho = previaSchema.parse(req.body);

    return sendSuccess(reply, await previaDaRotina(req.tenantContext.tenantId, rascunho));
  });

  app.post(base, doDono, async (req, reply) => {
    const { tenantId, userId } = req.tenantContext;
    const conteudo = criarRotinaSchema.parse(req.body);

    return sendSuccess(
      reply,
      await criarRotina(tenantId, { conteudo, usuarioId: userId }),
      HTTP_STATUS.CREATED,
    );
  });

  app.get(`${base}/:id`, doDono, async (req, reply) => {
    const { id } = rotinaParamSchema.parse(req.params);

    return sendSuccess(reply, await obterRotina(req.tenantContext.tenantId, id));
  });

  app.put(`${base}/:id`, doDono, async (req, reply) => {
    const { tenantId, userId } = req.tenantContext;
    const { id } = rotinaParamSchema.parse(req.params);
    const { versao, ...conteudo } = editarRotinaSchema.parse(req.body);

    return sendSuccess(
      reply,
      await editarRotina(tenantId, id, { conteudo, versao, usuarioId: userId }),
    );
  });

  app.put(`${base}/:id/ativa`, doDono, async (req, reply) => {
    const { tenantId, userId } = req.tenantContext;
    const { id } = rotinaParamSchema.parse(req.params);
    const { ativa } = ativaSchema.parse(req.body);

    return sendSuccess(
      reply,
      await definirAtivaDaRotina(tenantId, id, { ativa, usuarioId: userId }),
    );
  });

  app.delete(`${base}/:id`, doDono, async (req, reply) => {
    const { id } = rotinaParamSchema.parse(req.params);

    return sendSuccess(reply, await apagarRotinaDoTenant(req.tenantContext.tenantId, id));
  });

  app.get(`${base}/:id/versoes`, doDono, async (req, reply) => {
    const { id } = rotinaParamSchema.parse(req.params);

    return sendSuccess(reply, await listarVersoesDaRotina(req.tenantContext.tenantId, id));
  });
}
