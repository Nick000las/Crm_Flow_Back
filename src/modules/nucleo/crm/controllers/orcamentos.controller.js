/**
 * @file CONTROLLER: orçamentos do negócio (S2-D02), no painel do negócio. HTTP fino, atrás da flag
 * `crm.orcamentos`. As rotas ficam sob `/crm/oportunidades/:id`, então o hook de visibilidade (D4)
 * já dá 404 para funil oculto, lixeira e outro tenant. Todo papel humano lê, cria e edita (como a
 * oportunidade); passar do teto de desconto é só do DONO (conferido no service).
 */
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';

import { CRM_FEATURES, PDF_ORCAMENTO } from '../constants.js';
import { oportunidadeParamSchema } from '../schemas/oportunidades.schema.js';
import {
  criarOrcamentoBodySchema,
  editarOrcamentoBodySchema,
  historicoQuerySchema,
  mudarSituacaoBodySchema,
  novaVersaoBodySchema,
  orcamentoParamSchema,
} from '../schemas/orcamentos.schema.js';
import { baixarPdfDoOrcamento } from '../services/orcamento-pdf-download.service.js';
import {
  criarNovaVersao,
  criarOrcamento,
  editarOrcamento,
  excluirOrcamento,
  listarHistorico,
  listarOrcamentos,
  mudarSituacaoDoOrcamento,
  obterOrcamento,
} from '../services/orcamentos.service.js';

/** @param {import('fastify').FastifyRequest} req */
const autorDa = (req) => ({ usuarioId: req.tenantContext.userId, papel: req.tenantContext.role });

/** @param {import('fastify').FastifyRequest} req */
function alvoDa(req) {
  const { id, orcamentoId } = orcamentoParamSchema.parse(req.params);

  return { dealId: id, orcamentoId };
}

/**
 * - `GET /crm/oportunidades/:id/orcamentos`: lista, teto, `podeExcederTeto`, hoje e limites.
 * - `POST /crm/oportunidades/:id/orcamentos`: novo rascunho (201).
 * - `GET|PUT|DELETE /crm/oportunidades/:id/orcamentos/:orcamentoId`: um orçamento; editar e
 *   excluir só em rascunho; o PUT exige a `versao` vista.
 * - `POST .../:orcamentoId/situacao`: enviado, aceito ou recusado.
 * - `POST .../:orcamentoId/nova-versao`: copia para um rascunho novo (201).
 * - `GET .../:orcamentoId/historico`: quem, quando, antes e depois.
 * - `GET .../:orcamentoId/pdf`: o PDF com a marca do tenant (S2-D03), sob demanda, sem cache.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasOrcamentos(app) {
  const comFlag = { preHandler: [exigirFeature(CRM_FEATURES.ORCAMENTOS)] };

  app.get('/crm/oportunidades/:id/orcamentos', comFlag, async (req, reply) => {
    const { tenantId, role } = req.tenantContext;
    const { id } = oportunidadeParamSchema.parse(req.params);

    return sendSuccess(reply, await listarOrcamentos(tenantId, id, { papel: role }));
  });

  app.post('/crm/oportunidades/:id/orcamentos', comFlag, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const { id } = oportunidadeParamSchema.parse(req.params);
    const body = criarOrcamentoBodySchema.parse(req.body);

    return sendSuccess(
      reply,
      await criarOrcamento(tenantId, id, body, autorDa(req)),
      HTTP_STATUS.CREATED,
    );
  });

  app.get('/crm/oportunidades/:id/orcamentos/:orcamentoId', comFlag, async (req, reply) => {
    const { tenantId } = req.tenantContext;

    return sendSuccess(reply, await obterOrcamento(tenantId, alvoDa(req)));
  });

  app.put('/crm/oportunidades/:id/orcamentos/:orcamentoId', comFlag, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const body = editarOrcamentoBodySchema.parse(req.body);

    return sendSuccess(reply, await editarOrcamento(tenantId, alvoDa(req), body, autorDa(req)));
  });

  app.delete('/crm/oportunidades/:id/orcamentos/:orcamentoId', comFlag, async (req, reply) => {
    const { tenantId } = req.tenantContext;

    return sendSuccess(reply, await excluirOrcamento(tenantId, alvoDa(req), autorDa(req)));
  });

  app.post(
    '/crm/oportunidades/:id/orcamentos/:orcamentoId/situacao',
    comFlag,
    async (req, reply) => {
      const { tenantId } = req.tenantContext;
      const body = mudarSituacaoBodySchema.parse(req.body);

      return sendSuccess(
        reply,
        await mudarSituacaoDoOrcamento(tenantId, alvoDa(req), body, autorDa(req)),
      );
    },
  );

  app.post(
    '/crm/oportunidades/:id/orcamentos/:orcamentoId/nova-versao',
    comFlag,
    async (req, reply) => {
      const { tenantId } = req.tenantContext;
      const { excederTeto } = novaVersaoBodySchema.parse(req.body);

      return sendSuccess(
        reply,
        await criarNovaVersao(tenantId, alvoDa(req), { ...autorDa(req), excederTeto }),
        HTTP_STATUS.CREATED,
      );
    },
  );

  app.get(
    '/crm/oportunidades/:id/orcamentos/:orcamentoId/historico',
    comFlag,
    async (req, reply) => {
      const { tenantId } = req.tenantContext;
      const consulta = historicoQuerySchema.parse(req.query);

      return sendSuccess(reply, await listarHistorico(tenantId, alvoDa(req), consulta));
    },
  );

  app.get('/crm/oportunidades/:id/orcamentos/:orcamentoId/pdf', comFlag, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const { buffer, nomeDoArquivo } = await baixarPdfDoOrcamento(
      tenantId,
      alvoDa(req),
      autorDa(req),
    );

    return reply
      .header('Content-Type', PDF_ORCAMENTO.CONTENT_TYPE)
      .header('Content-Disposition', `attachment; filename="${nomeDoArquivo}"`)
      .header('Cache-Control', 'no-store')
      .header('X-Content-Type-Options', 'nosniff')
      .send(buffer);
  });
}
