/**
 * @file Rotas da página de status (M4 da sprint de negócio): as públicas, sem login, e as do
 * MASTER, que publica incidentes e manutenções. Do core: a plataforma inteira.
 */
import { z } from 'zod';

import { authenticateHook, requireRole } from '#core/auth/rbac.js';
import {
  ESTADO_COMPONENTE,
  LIMITES_INSCRICAO,
  LIMITES_TEXTO_STATUS,
  TEMPOS_STATUS,
  TIPO_INCIDENTE,
} from '#core/status/constants.js';
import {
  atualizarIncidente,
  cancelarInscricao,
  confirmarInscricao,
  criarIncidente,
  feedAtom,
  historicoPublico,
  incidentePublico,
  inscrever,
  listarIncidentesParaMaster,
  statusPublico,
} from '#core/status/status.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';

const idParamSchema = z.object({ id: z.string().uuid() });

const textoSchema = (max) => z.string().trim().min(1).max(max);

const impactoSchema = z.enum([
  ESTADO_COMPONENTE.DEGRADADO,
  ESTADO_COMPONENTE.PARCIAL,
  ESTADO_COMPONENTE.FORA,
  ESTADO_COMPONENTE.MANUTENCAO,
]);

const incidenteBodySchema = z.object({
  tipo: z.enum([TIPO_INCIDENTE.INCIDENTE, TIPO_INCIDENTE.MANUTENCAO]),
  titulo: textoSchema(LIMITES_TEXTO_STATUS.TITULO_MAX),
  impacto: impactoSchema,
  componentes: z.array(z.string().min(1)).min(1),
  mensagem: textoSchema(LIMITES_TEXTO_STATUS.MENSAGEM_MAX),
  inicioPrevisto: z.coerce.date().optional(),
  fimPrevisto: z.coerce.date().optional(),
});

const atualizacaoBodySchema = z.object({
  estado: z.string().min(1),
  mensagem: textoSchema(LIMITES_TEXTO_STATUS.MENSAGEM_MAX),
  impacto: impactoSchema.optional(),
});

const inscricaoBodySchema = z.object({
  email: z.string().trim().email().max(LIMITES_TEXTO_STATUS.EMAIL_MAX),
});

// O token dos links do e-mail (M6): confirmar e descadastrar.
const tokenBodySchema = z.object({ token: z.string().min(1).max(LIMITES_TEXTO_STATUS.EMAIL_MAX) });

/**
 * Rotas públicas, num escopo sob `/public/status` (o limite por IP vem de
 * `app.js`). A página pode ficar em cache por 30 s em qualquer camada.
 *
 * @param {import('fastify').FastifyInstance} publico
 */
export function registerStatusPublicRoutes(publico) {
  // Só a leitura bem-sucedida vai para cache compartilhado: um 429 ou 500
  // guardado num CDN seria entregue a outros visitantes.
  publico.addHook('onSend', async (req, reply) => {
    reply.header(
      'Cache-Control',
      req.method === 'GET' && reply.statusCode === HTTP_STATUS.OK
        ? `public, max-age=${TEMPOS_STATUS.CACHE_PUBLICO_SEGUNDOS}`
        : 'no-store',
    );
  });

  publico.get('/', async (_req, reply) => sendSuccess(reply, await statusPublico()));

  publico.get('/historico', async (_req, reply) => sendSuccess(reply, await historicoPublico()));

  publico.get('/incidentes/:id', async (req, reply) => {
    const { id } = idParamSchema.parse(req.params);

    return sendSuccess(reply, await incidentePublico(id));
  });

  publico.get('/feed.atom', async (req, reply) => {
    const link = `${req.protocol}://${req.host}${req.url.replace(/\/feed\.atom.*$/, '')}`;

    reply.type('application/atom+xml; charset=utf-8');

    return feedAtom({ titulo: 'Status da Matiz', link });
  });

  // 202 igual para e-mail novo ou já inscrito: não revela quem está na lista.
  // Limite próprio, abaixo do escopo: cada pedido pode mandar um e-mail.
  publico.post(
    '/inscricoes',
    {
      config: {
        rateLimit: {
          max: LIMITES_INSCRICAO.POR_IP_POR_HORA,
          timeWindow: TEMPOS_STATUS.MS_POR_HORA,
        },
      },
    },
    async (req, reply) => {
    const { email } = inscricaoBodySchema.parse(req.body);

      await inscrever(email);

      return sendSuccess(reply, { recebido: true }, HTTP_STATUS.ACCEPTED);
    },
  );

  // O token é assinado: dizer se valeu não revela nada de outra inscrição.
  publico.post('/inscricoes/confirmar', async (req, reply) => {
    const { token } = tokenBodySchema.parse(req.body);

    return sendSuccess(reply, { confirmado: await confirmarInscricao(token) });
  });

  // 200 sempre: token inexistente não se distingue de um já cancelado.
  publico.post('/inscricoes/cancelar', async (req, reply) => {
    const { token } = tokenBodySchema.parse(req.body);

    await cancelarInscricao(token);

    return sendSuccess(reply, { cancelado: true });
  });
}

/**
 * Publicação pelo MASTER (decisão do dono, 11/12: incidente do MASTER
 * sobrepõe o automático).
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registerAdminStatusRoutes(app) {
  const soMaster = { preHandler: [authenticateHook, requireRole([ROLES.MASTER])] };

  app.get('/admin/status/incidentes', soMaster, async (_req, reply) =>
    sendSuccess(reply, await listarIncidentesParaMaster()),
  );

  app.post('/admin/status/incidentes', soMaster, async (req, reply) => {
    const body = incidenteBodySchema.parse(req.body);

    return sendSuccess(
      reply,
      await criarIncidente({ ...body, autorId: req.tenantContext.userId }),
      HTTP_STATUS.CREATED,
    );
  });

  app.post('/admin/status/incidentes/:id/atualizacoes', soMaster, async (req, reply) => {
    const { id } = idParamSchema.parse(req.params);
    const body = atualizacaoBodySchema.parse(req.body);

    return sendSuccess(
      reply,
      await atualizarIncidente(id, { ...body, autorId: req.tenantContext.userId }),
    );
  });
}
