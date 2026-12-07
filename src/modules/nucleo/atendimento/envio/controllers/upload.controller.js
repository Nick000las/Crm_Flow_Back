/**
 * @file Controller HTTP do upload de mídia do atendente (INB-09): lê o multipart e delega ao
 * serviço, que valida e grava pelo C5.
 */
import multipart from '@fastify/multipart';

import { requireRole } from '#core/auth/rbac.js';
import { erroDeValidacao } from '#core/errors/app-error.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { TETO_DO_ARMAZENAMENTO_BYTES } from '#modules/nucleo/atendimento/canais/constants.js';
import { ATENDIMENTO_FEATURES } from '#modules/nucleo/atendimento/constants.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';

import { MENSAGENS_DO_UPLOAD, PAPEIS_DO_ENVIO } from '../constants.js';
import { conversaDoEnvioParamSchema } from '../schemas/envio.schema.js';
import { subirArquivoDoAtendente } from '../services/upload.service.js';

const MAX_CAMPOS = 5;
const CODIGO_ARQUIVO_GRANDE = 'FST_REQ_FILE_TOO_LARGE';

/**
 * Lê o único arquivo do multipart (campo `arquivo`); o tamanho passa de TETO + 1 = recusado.
 *
 * @param {import('fastify').FastifyRequest} req
 */
async function lerArquivo(req) {
  if (!req.isMultipart()) {
    throw erroDeValidacao('arquivo', MENSAGENS_DO_UPLOAD.NAO_MULTIPART);
  }

  for await (const parte of req.parts()) {
    if (parte.type !== 'file') {
      continue;
    }

    if (parte.fieldname !== 'arquivo') {
      await parte.toBuffer();
      continue;
    }

    try {
      return { buffer: await parte.toBuffer(), mime: parte.mimetype, nome: parte.filename };
    } catch (erro) {
      if (/** @type {{ code?: string }} */ (erro)?.code === CODIGO_ARQUIVO_GRANDE) {
        throw erroDeValidacao('tamanho', MENSAGENS_DO_UPLOAD.TAMANHO_EXCEDIDO);
      }

      throw erro;
    }
  }

  throw erroDeValidacao('arquivo', MENSAGENS_DO_UPLOAD.SEM_ARQUIVO);
}

/**
 * CONTROLLER: `POST /atendimento/conversas/:conversaId/arquivos` (multipart, campo `arquivo`).
 * DONO e OPERADOR, flag `atendimento.inbox`. Responde 201 com o `arquivoId` para o envio de
 * mídia (`POST .../mensagens`). O plugin multipart vive só neste escopo.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotaDeUpload(app) {
  app.register(async (escopo) => {
    await escopo.register(multipart, {
      limits: { fileSize: TETO_DO_ARMAZENAMENTO_BYTES, files: 1, fields: MAX_CAMPOS },
    });

    const opcoes = {
      preHandler: [requireRole(PAPEIS_DO_ENVIO), exigirFeature(ATENDIMENTO_FEATURES.INBOX)],
    };

    escopo.post('/atendimento/conversas/:conversaId/arquivos', opcoes, async (req, reply) => {
      const { tenantId, userId, role } = req.tenantContext;
      const { conversaId } = conversaDoEnvioParamSchema.parse(req.params);
      const arquivo = await lerArquivo(req);

      const resultado = await subirArquivoDoAtendente({
        tenantId,
        conversaId,
        leitor: { usuarioId: userId, papel: role },
        arquivo,
      });

      return sendSuccess(reply, resultado, HTTP_STATUS.CREATED);
    });
  });
}
