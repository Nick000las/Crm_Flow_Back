/**
 * @file CONTROLLER: rotas da integração da agenda com o Google Calendar (S2-B04). HTTP fino,
 * atrás da flag `agenda.base`, só para pessoas (DONO, MASTER e OPERADOR; nunca o BOT). O
 * callback do OAuth é rota PÚBLICA (o navegador volta do Google sem o token da Matiz): quem
 * autentica ali é o `state` assinado, preso ao tenant e ao usuário.
 */
import { requireRole } from '#core/auth/rbac.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { AGENDA_FEATURES } from '#modules/nucleo/agenda/constants.js';
import { ROLES } from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';

import {
  callbackQuerySchema,
  recursoDoVinculoParamSchema,
  vincularBodySchema,
} from '../schemas/google.schema.js';
import {
  concluirConexao,
  desconectar,
  desvincularCalendario,
  enderecoDeRetorno,
  estadoDaIntegracao,
  iniciarConexao,
  listarCalendarios,
  reprocessarSincronizacoes,
  vincularCalendario,
} from '../services/conexao.service.js';

const HTTP_REDIRECIONAMENTO = 302;

/** Pessoas do tenant (o BOT não conecta conta do Google). */
const PESSOAS = Object.freeze({
  preHandler: [
    requireRole([ROLES.DONO, ROLES.MASTER, ROLES.OPERADOR]),
    exigirFeature(AGENDA_FEATURES.BASE),
  ],
});

/**
 * CONTROLLER: Google Calendar da agenda (contrato em docs/bot/contratos.md, extensão do C14).
 *
 * - `GET /agenda/google/estado`: `{ configurado, mensagem, conexao, vinculos }` do usuário.
 * - `POST /agenda/google/conectar`: `{ url }` de autorização do Google (503 sem credenciais).
 * - `DELETE /agenda/google/conexao`: revoga no Google e apaga (`{ desconectado, revogadoNoGoogle }`).
 * - `GET /agenda/google/calendarios`: `{ calendarios: [{ id, nome, principal }] }`.
 * - `PUT /agenda/google/vinculos/:recursoId` `{ calendarioId }`: o vínculo.
 * - `DELETE /agenda/google/vinculos/:recursoId`: `{ desvinculado }`.
 * - `POST /agenda/google/sincronizacao/reprocessar`: `{ reprocessadas }`.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDoGoogle(app) {
  app.get('/agenda/google/estado', PESSOAS, async (req, reply) =>
    sendSuccess(reply, await estadoDaIntegracao(req.tenantContext)),
  );

  app.post('/agenda/google/conectar', PESSOAS, async (req, reply) =>
    sendSuccess(reply, iniciarConexao(req.tenantContext)),
  );

  app.delete('/agenda/google/conexao', PESSOAS, async (req, reply) =>
    sendSuccess(reply, await desconectar(req.tenantContext)),
  );

  app.get('/agenda/google/calendarios', PESSOAS, async (req, reply) =>
    sendSuccess(reply, await listarCalendarios(req.tenantContext)),
  );

  app.put('/agenda/google/vinculos/:recursoId', PESSOAS, async (req, reply) => {
    const { recursoId } = recursoDoVinculoParamSchema.parse(req.params);
    const { calendarioId } = vincularBodySchema.parse(req.body);

    return sendSuccess(
      reply,
      await vincularCalendario(req.tenantContext, { recursoId, calendarioId }),
    );
  });

  app.delete('/agenda/google/vinculos/:recursoId', PESSOAS, async (req, reply) => {
    const { recursoId } = recursoDoVinculoParamSchema.parse(req.params);

    return sendSuccess(reply, await desvincularCalendario(req.tenantContext, { recursoId }));
  });

  app.post('/agenda/google/sincronizacao/reprocessar', PESSOAS, async (req, reply) =>
    sendSuccess(reply, await reprocessarSincronizacoes(req.tenantContext)),
  );
}

/**
 * Rota pública do callback do OAuth: `GET /public/agenda/google/callback?code=&state=`. Devolve
 * o navegador para `${FRONTEND_URL}/configuracoes?google=conectado|erro&motivo=`. O `code` não
 * vai para log (o app grava só o caminho das rotas públicas).
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasPublicasDoGoogle(app) {
  app.get('/agenda/google/callback', async (req, reply) => {
    const consulta = callbackQuerySchema.safeParse(req.query);
    const { code, state, error } = consulta.success ? consulta.data : {};
    const resultado = await concluirConexao({ codigo: code, estado: state, erro: error });
    const destino = enderecoDeRetorno(resultado);

    if (destino) {
      return reply.redirect(destino, HTTP_REDIRECIONAMENTO);
    }

    return sendSuccess(
      reply,
      resultado.ok ? { google: 'conectado' } : { google: 'erro', ...resultado },
    );
  });
}
