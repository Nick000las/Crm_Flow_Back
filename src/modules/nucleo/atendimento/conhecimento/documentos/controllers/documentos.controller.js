/**
 * @file Controller HTTP dos documentos da base de conhecimento (S2-C01, BC-03): envio por
 * multipart, lista, estado, exclusão e reprocessamento. HTTP fino; as regras estão no service.
 */
import multipart from '@fastify/multipart';

import { requireRole } from '#core/auth/rbac.js';
import { erroDeValidacao } from '#core/errors/app-error.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { ATENDIMENTO_FEATURES } from '#modules/nucleo/atendimento/constants.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';

import { LIMITES_DOS_DOCUMENTOS, MENSAGENS_DOS_DOCUMENTOS } from '../constants.js';
import {
  auditoriaQuerySchema,
  configuracaoDocumentoBodySchema,
  documentoParamSchema,
  trechoParamSchema,
  validadeDoEnvioSchema,
  validadeDoTrechoBodySchema,
} from '../schemas/documentos.schema.js';
import {
  editarConfiguracaoDoDocumento,
  encerrarFilaDosDocumentos,
  enviarDocumento,
  excluirDocumentoDaBase,
  listarDocumentosDaBase,
  obterDocumento,
  reprocessarDocumento,
} from '../services/documentos.service.js';
import {
  editarValidadeDoTrecho,
  listarAuditoriaDosDocumentos,
  listarTrechosDoDocumento,
} from '../services/trechos.service.js';

const MAX_CAMPOS = 5;
const CODIGO_ARQUIVO_GRANDE = 'FST_REQ_FILE_TOO_LARGE';
const BASE = '/atendimento/conhecimento/documentos';

/**
 * Lê o único arquivo do multipart (campo `arquivo`) e o campo opcional `validoAte` (antes ou
 * depois do arquivo). Acima do teto, o plugin para de ler e vira 400.
 *
 * @param {import('fastify').FastifyRequest} req
 */
async function lerEnvio(req) {
  if (!req.isMultipart()) {
    throw erroDeValidacao('arquivo', MENSAGENS_DOS_DOCUMENTOS.NAO_MULTIPART);
  }

  let arquivo = null;
  let validoAte;

  for await (const parte of req.parts()) {
    if (parte.type !== 'file') {
      if (parte.fieldname === 'validoAte') {
        validoAte = parte.value;
      }

      continue;
    }

    if (parte.fieldname !== 'arquivo') {
      await parte.toBuffer();
      continue;
    }

    try {
      arquivo = { buffer: await parte.toBuffer(), nome: parte.filename };
    } catch (erro) {
      if (/** @type {{ code?: string }} */ (erro)?.code === CODIGO_ARQUIVO_GRANDE) {
        throw erroDeValidacao('arquivo', MENSAGENS_DOS_DOCUMENTOS.GRANDE);
      }

      throw erro;
    }
  }

  if (!arquivo) {
    throw erroDeValidacao('arquivo', MENSAGENS_DOS_DOCUMENTOS.SEM_ARQUIVO);
  }

  return { arquivo, ...validadeDoEnvioSchema.parse({ validoAte }) };
}

/**
 * CONTROLLER: só DONO, com a flag `atendimento.ia` (como a FAQ e os dados fixos).
 *
 * - `POST /atendimento/conhecimento/documentos` (multipart, campo `arquivo`): 201.
 * - `GET /atendimento/conhecimento/documentos`: lista e limites.
 * - `GET /atendimento/conhecimento/documentos/auditoria?cursor=`: a trilha (S3-F07).
 * - `GET .../:id/trechos` e `PUT .../:id/trechos/:trechoId`: validade por trecho (S3-F07).
 * - `GET /atendimento/conhecimento/documentos/:id`: o documento e o estado.
 * - `DELETE /atendimento/conhecimento/documentos/:id`: apaga documento, trechos e original.
 * - `POST /atendimento/conhecimento/documentos/:id/reprocessar`: nova versão na fila.
 * - `PUT /atendimento/conhecimento/documentos/:id`: validade, arquivamento e categoria (S2-C05).
 *
 * O plugin multipart vive só neste escopo.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDeDocumentos(app) {
  app.register(async (escopo) => {
    await escopo.register(multipart, {
      limits: {
        fileSize: LIMITES_DOS_DOCUMENTOS.TAMANHO_MAXIMO_BYTES,
        files: 1,
        fields: MAX_CAMPOS,
      },
    });

    escopo.addHook('onClose', async () => encerrarFilaDosDocumentos());

    const opcoes = {
      preHandler: [requireRole([ROLES.DONO]), exigirFeature(ATENDIMENTO_FEATURES.IA)],
    };

    escopo.post(BASE, opcoes, async (req, reply) => {
      const { tenantId, userId } = req.tenantContext;
      const envio = await lerEnvio(req);
      const documento = await enviarDocumento({ tenantId, usuarioId: userId ?? null, ...envio });

      return sendSuccess(reply, documento, HTTP_STATUS.CREATED);
    });

    escopo.get(BASE, opcoes, async (req, reply) =>
      sendSuccess(reply, await listarDocumentosDaBase(req.tenantContext.tenantId)),
    );

    escopo.get(`${BASE}/auditoria`, opcoes, async (req, reply) => {
      const filtro = auditoriaQuerySchema.parse(req.query);

      return sendSuccess(
        reply,
        await listarAuditoriaDosDocumentos(req.tenantContext.tenantId, filtro),
      );
    });

    escopo.get(`${BASE}/:id/trechos`, opcoes, async (req, reply) => {
      const { id } = documentoParamSchema.parse(req.params);

      return sendSuccess(reply, await listarTrechosDoDocumento(req.tenantContext.tenantId, id));
    });

    escopo.put(`${BASE}/:id/trechos/:trechoId`, opcoes, async (req, reply) => {
      const { id, trechoId } = trechoParamSchema.parse(req.params);
      const { validoAte } = validadeDoTrechoBodySchema.parse(req.body);
      const { tenantId, userId } = req.tenantContext;

      return sendSuccess(
        reply,
        await editarValidadeDoTrecho(tenantId, userId ?? null, {
          documentoId: id,
          trechoId,
          validoAte,
        }),
      );
    });

    escopo.get(`${BASE}/:id`, opcoes, async (req, reply) => {
      const { id } = documentoParamSchema.parse(req.params);

      return sendSuccess(reply, await obterDocumento(req.tenantContext.tenantId, id));
    });

    escopo.delete(`${BASE}/:id`, opcoes, async (req, reply) => {
      const { id } = documentoParamSchema.parse(req.params);

      return sendSuccess(reply, await excluirDocumentoDaBase(req.tenantContext.tenantId, id));
    });

    escopo.put(`${BASE}/:id`, opcoes, async (req, reply) => {
      const { id } = documentoParamSchema.parse(req.params);
      const pedido = configuracaoDocumentoBodySchema.parse(req.body);

      return sendSuccess(
        reply,
        await editarConfiguracaoDoDocumento(
          req.tenantContext.tenantId,
          req.tenantContext.userId ?? null,
          id,
          pedido,
        ),
      );
    });

    escopo.post(`${BASE}/:id/reprocessar`, opcoes, async (req, reply) => {
      const { id } = documentoParamSchema.parse(req.params);

      return sendSuccess(reply, await reprocessarDocumento(req.tenantContext.tenantId, id));
    });
  });
}
