/**
 * @file CONTROLLER: HTTP fino. NUNCA importa nada de `adapters/`. Upload multipart só existe
 * nestas rotas — o plugin é registrado aqui, no escopo do módulo, não globalmente no app.
 */
import multipart from '@fastify/multipart';

import { dadosDaRequisicao } from '#core/acessos/acessos.js';
import { listarExportacoes, paginacaoDasExportacoesSchema } from '#core/acessos/exportacoes.js';
import { requireRole } from '#core/auth/rbac.js';
import { AppError } from '#core/errors/app-error.js';
import { ROTA_BLOQUEADA_NA_IMPERSONACAO, ROTA_DE_LEITURA } from '#core/impersonacao/constants.js';
import { ROTA_DA_JANELA_DE_EXPORTACAO } from '#core/tenant/status-acesso.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';
import { sendSuccess } from '#shared/http/response.js';

import {
  ARQUIVOS_EXPORTACAO,
  EXPORTACAO,
  FORMATOS_EXPORTACAO,
  IMPORTACAO,
  PAPEIS_GESTAO,
  TIPOS_EXPORTACAO,
} from '../constants.js';
import {
  colunasDaExportacaoQuerySchema,
  confirmarImportacaoBodySchema,
  exportarLeadsBodySchema,
  exportarOportunidadesBodySchema,
  exportarTarefasBodySchema,
  importJobIdParamSchema,
  permissaoDeExportarBodySchema,
  permissaoDeExportarParamSchema,
  validarImportacaoCamposSchema,
} from '../schemas/import-export.schema.js';
import { exportarLeads } from '../services/export.service.js';
import {
  colunasDoPapel,
  definirPermissao,
  exigirPermissaoDeExportar,
  exportarRegistros,
  listarPermissoesDeExportar,
  podeExportar,
} from '../services/exportacao.service.js';
import {
  confirmarImportacao,
  encerrarImportacao,
  obterStatusImportacao,
  previsualizarImportacao,
  validarImportacao,
} from '../services/import.service.js';

const EXTENSAO_XLSX = '.xlsx';

/** Quem chega às rotas de exportação; o OPERADOR, só com a permissão (M5). */
const PAPEIS_QUE_EXPORTAM = Object.freeze([ROLES.DONO, ROLES.MASTER, ROLES.OPERADOR]);

/**
 * Exportar: bloqueado na impersonação (M4) e liberado na janela de 30 dias
 * depois do cancelamento (M5).
 */
const CONFIG_DA_EXPORTACAO = Object.freeze({
  ...ROTA_BLOQUEADA_NA_IMPERSONACAO,
  ...ROTA_DA_JANELA_DE_EXPORTACAO,
});

/** Leitura de apoio da tela de exportação: vale na janela e no modo leitura. */
const CONFIG_DE_APOIO = Object.freeze({ ...ROTA_DE_LEITURA, ...ROTA_DA_JANELA_DE_EXPORTACAO });

/**
 * @param {import('fastify').FastifyReply} reply
 * @param {string} tipo
 * @param {string} formato
 * @param {Buffer} arquivo
 */
function enviarArquivo(reply, tipo, formato, arquivo) {
  const csv = formato === FORMATOS_EXPORTACAO.CSV;

  return reply
    .header('Content-Type', csv ? EXPORTACAO.CONTENT_TYPE_CSV : EXPORTACAO.CONTENT_TYPE)
    .header(
      'Content-Disposition',
      `attachment; filename="${ARQUIVOS_EXPORTACAO[tipo].nome}.${csv ? 'csv' : 'xlsx'}"`,
    )
    .send(arquivo);
}

/**
 * CONTROLLER: HTTP fino. NUNCA importa nada de `adapters/`.
 * Upload multipart só existe nestas rotas — o plugin é registrado aqui,
 * no escopo do módulo, não globalmente no app.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export async function registrarRotasImportExport(app) {
  const apenasGestao = { preHandler: requireRole(PAPEIS_GESTAO) };

  await app.register(multipart, {
    limits: { fileSize: IMPORTACAO.TAMANHO_MAXIMO_ARQUIVO_BYTES, files: 1 },
  });

  app.addHook('onClose', async () => encerrarImportacao());

  app.post('/crm/import/preview', { ...apenasGestao, config: ROTA_DE_LEITURA }, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const { arquivo } = await lerMultipart(req);

    return sendSuccess(reply, await previsualizarImportacao(tenantId, arquivo));
  });

  app.post('/crm/import/validate', apenasGestao, async (req, reply) => {
    const { tenantId, userId } = req.tenantContext;
    const { arquivo, campos } = await lerMultipart(req);
    const opcoes = validarImportacaoCamposSchema.parse(campos);

    return sendSuccess(reply, await validarImportacao(tenantId, userId, arquivo, opcoes));
  });

  app.post('/crm/import/:jobId/confirm', apenasGestao, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const { jobId } = importJobIdParamSchema.parse(req.params);
    const body = confirmarImportacaoBodySchema.parse(req.body ?? {});

    return sendSuccess(reply, await confirmarImportacao(tenantId, jobId, body));
  });

  app.get('/crm/import/:jobId', apenasGestao, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const { jobId } = importJobIdParamSchema.parse(req.params);

    return sendSuccess(reply, await obterStatusImportacao(tenantId, jobId));
  });

  registrarRotasDeExportacao(app);
}

/**
 * Exportação (M5, decisões do dono em 12/12): pessoas, oportunidades e
 * tarefas; a permissão por usuário que o DONO concede; o registro.
 *
 * @param {import('fastify').FastifyInstance} app
 */
function registrarRotasDeExportacao(app) {
  const exporta = {
    preHandler: [
      requireRole(PAPEIS_QUE_EXPORTAM),
      async (req) => exigirPermissaoDeExportar(req.tenantContext),
    ],
    config: CONFIG_DA_EXPORTACAO,
  };
  const apoio = { preHandler: requireRole(PAPEIS_QUE_EXPORTAM), config: CONFIG_DE_APOIO };
  const soDono = { preHandler: requireRole([ROLES.DONO]) };

  app.post('/crm/export', exporta, async (req, reply) => {
    const { tenantId, userId, role } = req.tenantContext;
    const body = exportarLeadsBodySchema.parse(req.body ?? {});
    const arquivo = await exportarLeads(tenantId, body, userId, {
      papel: role,
      ip: dadosDaRequisicao(req).ip,
    });

    return enviarArquivo(reply, TIPOS_EXPORTACAO.PESSOAS, body.formato, arquivo);
  });

  for (const [tipo, schema] of [
    [TIPOS_EXPORTACAO.OPORTUNIDADES, exportarOportunidadesBodySchema],
    [TIPOS_EXPORTACAO.TAREFAS, exportarTarefasBodySchema],
  ]) {
    app.post(`/crm/export/${tipo}`, exporta, async (req, reply) => {
      const body = schema.parse(req.body ?? {});
      const arquivo = await exportarRegistros(req.tenantContext, tipo, body, {
        ip: dadosDaRequisicao(req).ip,
      });

      return enviarArquivo(reply, tipo, body.formato, arquivo);
    });
  }

  app.get('/crm/export/colunas', apoio, async (req, reply) => {
    const { tipo } = colunasDaExportacaoQuerySchema.parse(req.query);
    const { tenantId, role } = req.tenantContext;

    return sendSuccess(reply, await colunasDoPapel(tenantId, role, tipo));
  });

  app.get('/crm/export/permissao', apoio, async (req, reply) =>
    sendSuccess(reply, { podeExportar: await podeExportar(req.tenantContext) }),
  );

  app.get('/crm/export/permissoes', soDono, async (req, reply) =>
    sendSuccess(reply, await listarPermissoesDeExportar(req.tenantContext.tenantId)),
  );

  // O suporte nunca concede acesso a dados (M4).
  app.put(
    '/crm/export/permissoes/:usuarioId',
    { ...soDono, config: ROTA_BLOQUEADA_NA_IMPERSONACAO },
    async (req, reply) => {
      const { usuarioId } = permissaoDeExportarParamSchema.parse(req.params);
      const { podeExportar: pode } = permissaoDeExportarBodySchema.parse(req.body);

      return sendSuccess(
        reply,
        await definirPermissao(req.tenantContext, { usuarioId, podeExportar: pode }),
      );
    },
  );

  // O registro: o DONO lê o do tenant (o MASTER, pelo painel).
  app.get(
    '/crm/exportacoes',
    { ...soDono, config: ROTA_DA_JANELA_DE_EXPORTACAO },
    async (req, reply) =>
      sendSuccess(
        reply,
        await listarExportacoes(
          req.tenantContext.tenantId,
          paginacaoDasExportacoesSchema.parse(req.query),
        ),
      ),
  );
}

/**
 * Lê o multipart inteiro (arquivo + campos de texto em qualquer ordem).
 * O `toBuffer()` respeita o `fileSize` do plugin e lança 413 se passar.
 *
 * @param {import('fastify').FastifyRequest} req
 * @returns {Promise<{ arquivo: Buffer, campos: Record<string, string> }>}
 */
async function lerMultipart(req) {
  if (!req.isMultipart()) {
    throw erroDeArquivo('Envie a planilha como multipart/form-data (campo "arquivo")');
  }

  let arquivo = null;
  /** @type {Record<string, string>} */
  const campos = {};

  for await (const parte of req.parts()) {
    if (parte.type === 'file') {
      if (!parte.filename.toLowerCase().endsWith(EXTENSAO_XLSX)) {
        throw erroDeArquivo('Envie um arquivo .xlsx');
      }

      arquivo = await parte.toBuffer();
    } else {
      campos[parte.fieldname] = String(parte.value);
    }
  }

  if (!arquivo) {
    throw erroDeArquivo('Envie a planilha no campo "arquivo"');
  }

  return { arquivo, campos };
}

/** @param {string} mensagem */
function erroDeArquivo(mensagem) {
  return new AppError({
    statusCode: HTTP_STATUS.BAD_REQUEST,
    code: ERROR_CODES.VALIDATION_ERROR,
    message: mensagem,
    fields: { arquivo: [mensagem] },
  });
}
