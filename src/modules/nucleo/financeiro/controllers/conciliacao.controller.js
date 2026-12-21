/**
 * @file Rotas da conciliação (M7.2): importar o extrato (multipart, conta na query), listar as
 * linhas com sugestões, conciliar, desconciliar, ignorar e reabrir. Só o DONO.
 */
import multipart from '@fastify/multipart';

import { TETO_POR_ARQUIVO_BYTES } from '#core/armazenamento/constants.js';
import { lerArquivoDoMultipart } from '#core/armazenamento/multipart.js';
import { requireRole } from '#core/auth/rbac.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';

import { MENSAGENS_DO_EXTRATO, PAPEIS_DO_FINANCEIRO } from '../constants.js';
import {
  conciliarBodySchema,
  idParamSchema,
  importarExtratoQuerySchema,
  listarLinhasQuerySchema,
} from '../schemas/financeiro.schema.js';
import * as conciliacao from '../services/conciliacao.service.js';

const MAX_CAMPOS = 5;

/** @param {import('fastify').FastifyRequest} req */
const contexto = (req) => {
  const { tenantId, userId, role } = req.tenantContext;

  return { tenantId, userId, role };
};

/**
 * CONTROLLER: `POST /financeiro/extratos?contaId=` (201), `GET /financeiro/extratos/linhas`,
 * `POST /financeiro/extratos/linhas/:id/(conciliar|desconciliar|ignorar|reabrir)`.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDeConciliacao(app) {
  const opcoes = { preHandler: [requireRole(PAPEIS_DO_FINANCEIRO)] };
  const linhas = '/financeiro/extratos/linhas';

  // O plugin multipart vive só neste escopo.
  app.register(async (escopo) => {
    await escopo.register(multipart, {
      limits: { fileSize: TETO_POR_ARQUIVO_BYTES, files: 1, fields: MAX_CAMPOS },
    });

    escopo.post('/financeiro/extratos', opcoes, async (req, reply) => {
      const { contaId } = importarExtratoQuerySchema.parse(req.query);
      const arquivo = await lerArquivoDoMultipart(req, MENSAGENS_DO_EXTRATO);

      return sendSuccess(
        reply,
        await conciliacao.importarExtrato(contexto(req), contaId, arquivo),
        HTTP_STATUS.CREATED,
      );
    });
  });

  app.get(linhas, opcoes, async (req, reply) =>
    sendSuccess(
      reply,
      await conciliacao.listarLinhas(contexto(req), listarLinhasQuerySchema.parse(req.query)),
    ),
  );

  app.post(`${linhas}/:id/conciliar`, opcoes, async (req, reply) => {
    const { id } = idParamSchema.parse(req.params);
    const corpo = conciliarBodySchema.parse(req.body);

    return sendSuccess(reply, await conciliacao.conciliar(contexto(req), id, corpo));
  });

  app.post(`${linhas}/:id/desconciliar`, opcoes, async (req, reply) => {
    const { id } = idParamSchema.parse(req.params);

    return sendSuccess(reply, await conciliacao.desconciliar(contexto(req), id));
  });

  app.post(`${linhas}/:id/ignorar`, opcoes, async (req, reply) => {
    const { id } = idParamSchema.parse(req.params);

    return sendSuccess(reply, await conciliacao.mudarIgnorada(contexto(req), id, true));
  });

  app.post(`${linhas}/:id/reabrir`, opcoes, async (req, reply) => {
    const { id } = idParamSchema.parse(req.params);

    return sendSuccess(reply, await conciliacao.mudarIgnorada(contexto(req), id, false));
  });
}
