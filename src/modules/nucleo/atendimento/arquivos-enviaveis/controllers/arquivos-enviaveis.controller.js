/**
 * @file Controller HTTP da biblioteca de arquivos enviáveis (S2-D01, RESP-12). HTTP fino; as
 * regras estão no service.
 */
import multipart from '@fastify/multipart';

import { requireRole } from '#core/auth/rbac.js';
import { erroDeValidacao } from '#core/errors/app-error.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { ATENDIMENTO_FEATURES } from '#modules/nucleo/atendimento/constants.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';

import { LIMITES_DOS_ARQUIVOS_ENVIAVEIS, MENSAGENS_DA_BIBLIOTECA } from '../constants.js';
import {
  arquivoEnviavelParamSchema,
  auditoriaQuerySchema,
  edicaoBodySchema,
  envioManualBodySchema,
  listaQuerySchema,
} from '../schemas/arquivos-enviaveis.schema.js';
import {
  auditoriaDaBiblioteca,
  editarArquivoEnviavel,
  enviarDaBiblioteca,
  enviarParaABiblioteca,
  listarBiblioteca,
  obterArquivoEnviavel,
  removerDaBiblioteca,
  urlDoArquivoEnviavel,
} from '../services/arquivos-enviaveis.service.js';

const MAX_CAMPOS = 8;
const CODIGO_ARQUIVO_GRANDE = 'FST_REQ_FILE_TOO_LARGE';
const BASE = '/atendimento/arquivos-enviaveis';
/** Campos de texto do multipart: valor cortado antes de chegar ao service. */
const CAMPOS_DO_UPLOAD = Object.freeze(['nome', 'quandoEnviar', 'tags']);

/**
 * Lê o multipart: o único arquivo (campo `arquivo`) e os campos de texto (`nome`, `quandoEnviar`
 * e `tags`). Acima do teto, o plugin para de ler e vira 400.
 *
 * @param {import('fastify').FastifyRequest} req
 */
async function lerEnvio(req) {
  if (!req.isMultipart()) {
    throw erroDeValidacao('arquivo', MENSAGENS_DA_BIBLIOTECA.NAO_MULTIPART);
  }

  /** @type {{ buffer: Buffer, nome: string | undefined } | null} */
  let arquivo = null;
  /** @type {Record<string, string>} */
  const campos = {};

  for await (const parte of req.parts()) {
    if (parte.type === 'field') {
      if (CAMPOS_DO_UPLOAD.includes(parte.fieldname) && typeof parte.value === 'string') {
        campos[parte.fieldname] = parte.value;
      }

      continue;
    }

    if (parte.fieldname !== 'arquivo' || arquivo) {
      await parte.toBuffer();
      continue;
    }

    try {
      arquivo = { buffer: await parte.toBuffer(), nome: parte.filename };
    } catch (erro) {
      if (/** @type {{ code?: string }} */ (erro)?.code === CODIGO_ARQUIVO_GRANDE) {
        throw erroDeValidacao('arquivo', MENSAGENS_DA_BIBLIOTECA.ACIMA_DO_LIMITE);
      }

      throw erro;
    }
  }

  if (!arquivo) {
    throw erroDeValidacao('arquivo', MENSAGENS_DA_BIBLIOTECA.SEM_ARQUIVO);
  }

  return { arquivo, ...campos };
}

/**
 * CONTROLLER (flag `atendimento.inbox`):
 *
 * - `POST /atendimento/arquivos-enviaveis` (multipart: `arquivo`, `quandoEnviar`, `nome` e `tags`
 *   opcionais): DONO, 201.
 * - `GET /atendimento/arquivos-enviaveis`: DONO e OPERADOR (o operador lista para enviar).
 * - `GET /atendimento/arquivos-enviaveis/auditoria`: DONO.
 * - `GET /atendimento/arquivos-enviaveis/:id`: DONO e OPERADOR.
 * - `GET /atendimento/arquivos-enviaveis/:id/url`: DONO e OPERADOR, URL assinada curta.
 * - `PATCH /atendimento/arquivos-enviaveis/:id`: DONO (nome, quando enviar, tags, arquivar).
 * - `DELETE /atendimento/arquivos-enviaveis/:id`: DONO.
 * - `POST /atendimento/arquivos-enviaveis/:id/enviar` (`{ conversaId }`): DONO e OPERADOR,
 *   envio manual numa conversa que a pessoa vê.
 *
 * O plugin multipart vive só no escopo do upload.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDeArquivosEnviaveis(app) {
  const flag = exigirFeature(ATENDIMENTO_FEATURES.INBOX);
  const gestao = { preHandler: [requireRole([ROLES.DONO]), flag] };
  const equipe = { preHandler: [requireRole([ROLES.DONO, ROLES.OPERADOR]), flag] };

  app.register(async (escopo) => {
    await escopo.register(multipart, {
      limits: {
        fileSize: LIMITES_DOS_ARQUIVOS_ENVIAVEIS.TAMANHO_MAXIMO_DO_UPLOAD_BYTES,
        files: 1,
        fields: MAX_CAMPOS,
      },
    });

    escopo.post(BASE, gestao, async (req, reply) => {
      const { tenantId, userId } = req.tenantContext;
      const envio = await lerEnvio(req);
      const item = await enviarParaABiblioteca({ tenantId, usuarioId: userId ?? null, ...envio });

      return sendSuccess(reply, item, HTTP_STATUS.CREATED);
    });
  });

  app.get(BASE, equipe, async (req, reply) => {
    const { estado } = listaQuerySchema.parse(req.query);

    return sendSuccess(reply, await listarBiblioteca(req.tenantContext.tenantId, { estado }));
  });

  app.get(`${BASE}/auditoria`, gestao, async (req, reply) => {
    const { arquivoId } = auditoriaQuerySchema.parse(req.query);

    return sendSuccess(
      reply,
      await auditoriaDaBiblioteca(req.tenantContext.tenantId, { arquivoEnviavelId: arquivoId }),
    );
  });

  app.get(`${BASE}/:id`, equipe, async (req, reply) => {
    const { id } = arquivoEnviavelParamSchema.parse(req.params);

    return sendSuccess(reply, await obterArquivoEnviavel(req.tenantContext.tenantId, id));
  });

  app.get(`${BASE}/:id/url`, equipe, async (req, reply) => {
    const { id } = arquivoEnviavelParamSchema.parse(req.params);

    return sendSuccess(reply, await urlDoArquivoEnviavel(req.tenantContext.tenantId, id));
  });

  app.patch(`${BASE}/:id`, gestao, async (req, reply) => {
    const { tenantId, userId } = req.tenantContext;
    const { id } = arquivoEnviavelParamSchema.parse(req.params);
    const corpo = edicaoBodySchema.parse(req.body);

    return sendSuccess(reply, await editarArquivoEnviavel(tenantId, userId, id, corpo));
  });

  app.delete(`${BASE}/:id`, gestao, async (req, reply) => {
    const { tenantId, userId } = req.tenantContext;
    const { id } = arquivoEnviavelParamSchema.parse(req.params);

    return sendSuccess(reply, await removerDaBiblioteca(tenantId, userId, id));
  });

  app.post(`${BASE}/:id/enviar`, equipe, async (req, reply) => {
    const { tenantId, userId, role } = req.tenantContext;
    const { id } = arquivoEnviavelParamSchema.parse(req.params);
    const { conversaId } = envioManualBodySchema.parse(req.body);

    return sendSuccess(
      reply,
      await enviarDaBiblioteca({
        tenantId,
        usuarioId: userId,
        papel: role,
        conversaId,
        arquivoEnviavelId: id,
      }),
      HTTP_STATUS.CREATED,
    );
  });
}
