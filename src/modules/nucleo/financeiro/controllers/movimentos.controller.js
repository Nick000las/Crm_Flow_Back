/**
 * @file Rotas dos movimentos do financeiro (M7.1): baixa, estorno, comprovante (multipart) e
 * transferência entre contas. Só o DONO.
 */
import multipart from '@fastify/multipart';

import { TETO_POR_ARQUIVO_BYTES } from '#core/armazenamento/constants.js';
import { lerArquivoDoMultipart } from '#core/armazenamento/multipart.js';
import { requireRole } from '#core/auth/rbac.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';

import { MENSAGENS_DO_UPLOAD, PAPEIS_DO_FINANCEIRO } from '../constants.js';
import {
  criarBaixaBodySchema,
  criarTransferenciaBodySchema,
  estornoBodySchema,
  idParamSchema,
  listarTransferenciasQuerySchema,
} from '../schemas/financeiro.schema.js';
import * as movimentos from '../services/movimentos.service.js';

const MAX_CAMPOS = 5;

/** @param {import('fastify').FastifyRequest} req */
const contexto = (req) => {
  const { tenantId, userId, role } = req.tenantContext;

  return { tenantId, userId, role };
};

/**
 * CONTROLLER: `POST /financeiro/lancamentos/:id/baixas` (201 nova; 200 a mesma chave repetida),
 * `POST /financeiro/baixas/:id/estornar`, `PUT|GET /financeiro/baixas/:id/comprovante`,
 * `GET|POST /financeiro/transferencias` e `POST /financeiro/transferencias/:id/estornar`.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDeMovimentos(app) {
  const opcoes = { preHandler: [requireRole(PAPEIS_DO_FINANCEIRO)] };

  app.post('/financeiro/lancamentos/:id/baixas', opcoes, async (req, reply) => {
    const { id } = idParamSchema.parse(req.params);
    const corpo = criarBaixaBodySchema.parse(req.body);
    const { baixa, criada } = await movimentos.registrarBaixa(contexto(req), id, corpo);

    return sendSuccess(reply, baixa, criada ? HTTP_STATUS.CREATED : HTTP_STATUS.OK);
  });

  app.post('/financeiro/baixas/:id/estornar', opcoes, async (req, reply) => {
    const { id } = idParamSchema.parse(req.params);
    const { motivo } = estornoBodySchema.parse(req.body);

    return sendSuccess(reply, await movimentos.estornarBaixa(contexto(req), id, motivo));
  });

  app.get('/financeiro/baixas/:id/comprovante', opcoes, async (req, reply) => {
    const { id } = idParamSchema.parse(req.params);

    return sendSuccess(reply, await movimentos.urlDoComprovante(contexto(req), id));
  });

  // O plugin multipart vive só neste escopo.
  app.register(async (escopo) => {
    await escopo.register(multipart, {
      limits: { fileSize: TETO_POR_ARQUIVO_BYTES, files: 1, fields: MAX_CAMPOS },
    });

    escopo.put('/financeiro/baixas/:id/comprovante', opcoes, async (req, reply) => {
      const { id } = idParamSchema.parse(req.params);
      const arquivo = await lerArquivoDoMultipart(req, MENSAGENS_DO_UPLOAD);

      return sendSuccess(reply, await movimentos.enviarComprovante(contexto(req), id, arquivo));
    });
  });

  app.get('/financeiro/transferencias', opcoes, async (req, reply) => {
    const filtro = listarTransferenciasQuerySchema.parse(req.query);

    return sendSuccess(reply, await movimentos.listarTransferencias(contexto(req), filtro));
  });

  app.post('/financeiro/transferencias', opcoes, async (req, reply) => {
    const corpo = criarTransferenciaBodySchema.parse(req.body);
    const { transferencia, criada } = await movimentos.criarTransferencia(contexto(req), corpo);

    return sendSuccess(reply, transferencia, criada ? HTTP_STATUS.CREATED : HTTP_STATUS.OK);
  });

  app.post('/financeiro/transferencias/:id/estornar', opcoes, async (req, reply) => {
    const { id } = idParamSchema.parse(req.params);
    const { motivo } = estornoBodySchema.parse(req.body);

    return sendSuccess(reply, await movimentos.estornarTransferencia(contexto(req), id, motivo));
  });
}
