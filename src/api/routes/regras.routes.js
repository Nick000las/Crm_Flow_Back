/**
 * @file Regras do tenant versionadas (M8.1 da sprint de negócio). Do core: os tipos vêm dos módulos
 * contratados (`Module.tiposDeRegra`). Só o DONO usa (decisão do dono, 21/12/2026).
 */
import { z } from 'zod';

import { authenticateHook, requireRole } from '#core/auth/rbac.js';
import { ROTA_BLOQUEADA_NA_IMPERSONACAO } from '#core/impersonacao/constants.js';
import { modulosNegadosNaSessao } from '#core/registry/modules.js';
import { LIMITES_DE_REGRAS } from '#core/regras/constants.js';
import {
  arquivarRegra,
  ativarRegra,
  buscarRegra,
  criarRegra,
  listarRegras,
  listarTipos,
  listarVersoes,
  previaDaRegra,
  restaurarVersao,
  salvarRascunho,
} from '#core/regras/regras.service.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';
import { uuidSchema } from '#shared/validators/index.js';

const idParamSchema = z.object({ id: uuidSchema });

const nomeSchema = z.string().trim().min(1).max(LIMITES_DE_REGRAS.NOME);
const textoOriginalSchema = z.string().trim().min(1).max(LIMITES_DE_REGRAS.TEXTO_ORIGINAL);

const listarQuerySchema = z.object({ tipo: z.string().min(1).max(LIMITES_DE_REGRAS.TIPO).optional() }).strict();

const criarBodySchema = z
  .object({
    tipo: z.string().min(1).max(LIMITES_DE_REGRAS.TIPO),
    nome: nomeSchema,
    dados: z.unknown(),
    textoOriginal: textoOriginalSchema.nullish(),
  })
  .strict();

const rascunhoBodySchema = z
  .object({
    nome: nomeSchema.optional(),
    dados: z.unknown(),
    textoOriginal: textoOriginalSchema.nullish(),
  })
  .strict();

const ativarBodySchema = z
  .object({ previaHash: z.string().regex(/^[0-9a-f]{64}$/).optional() })
  .strict();

const restaurarBodySchema = z.object({ versao: z.number().int().min(1).max(LIMITES_DE_REGRAS.VERSAO_MAXIMA) }).strict();

/**
 * Escrever é bloqueado na sessão de suporte (M4): o suporte não muda regra pelo cliente. E só lê
 * a regra de módulo sensível (o financeiro) que o DONO concedeu.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registerRegrasRoutes(app) {
  const leitura = { preHandler: [authenticateHook, requireRole([ROLES.DONO])] };
  const escrita = { ...leitura, config: ROTA_BLOQUEADA_NA_IMPERSONACAO };
  /** @param {import('fastify').FastifyRequest} req */
  const ator = (req) => ({ tenantId: req.tenantContext.tenantId, userId: req.tenantContext.userId });
  /** @param {import('fastify').FastifyRequest} req */
  const negados = (req) => modulosNegadosNaSessao(req.tenantContext);

  app.get('/regras/tipos', leitura, async (req, reply) =>
    sendSuccess(reply, await listarTipos(req.tenantContext.tenantId, negados(req))),
  );

  app.get('/regras', leitura, async (req, reply) => {
    const { tipo } = listarQuerySchema.parse(req.query);

    return sendSuccess(reply, await listarRegras(req.tenantContext.tenantId, tipo, negados(req)));
  });

  app.post('/regras', escrita, async (req, reply) =>
    sendSuccess(
      reply,
      await criarRegra(ator(req), criarBodySchema.parse(req.body)),
      HTTP_STATUS.CREATED,
    ),
  );

  app.get('/regras/:id', leitura, async (req, reply) => {
    const { id } = idParamSchema.parse(req.params);

    return sendSuccess(reply, await buscarRegra(req.tenantContext.tenantId, id, negados(req)));
  });

  app.put('/regras/:id/rascunho', escrita, async (req, reply) => {
    const { id } = idParamSchema.parse(req.params);

    return sendSuccess(reply, await salvarRascunho(ator(req), id, rascunhoBodySchema.parse(req.body)));
  });

  app.get('/regras/:id/previa', leitura, async (req, reply) => {
    const { id } = idParamSchema.parse(req.params);

    return sendSuccess(reply, await previaDaRegra(req.tenantContext.tenantId, id, negados(req)));
  });

  app.post('/regras/:id/ativar', escrita, async (req, reply) => {
    const { id } = idParamSchema.parse(req.params);

    return sendSuccess(reply, await ativarRegra(ator(req), id, ativarBodySchema.parse(req.body ?? {})));
  });

  app.get('/regras/:id/versoes', leitura, async (req, reply) => {
    const { id } = idParamSchema.parse(req.params);

    return sendSuccess(reply, await listarVersoes(req.tenantContext.tenantId, id, negados(req)));
  });

  app.post('/regras/:id/restaurar', escrita, async (req, reply) => {
    const { id } = idParamSchema.parse(req.params);
    const { versao } = restaurarBodySchema.parse(req.body);

    return sendSuccess(reply, await restaurarVersao(ator(req), id, versao));
  });

  app.delete('/regras/:id', escrita, async (req, reply) => {
    const { id } = idParamSchema.parse(req.params);

    return sendSuccess(reply, await arquivarRegra(ator(req), id));
  });
}
