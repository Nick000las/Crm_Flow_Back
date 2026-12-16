/** @file Rotas da moderação da conversa (S2-G08). Ligado por `atendimento/index.js`. */
import { registrarRotasDaModeracao } from './controllers/moderacao.controller.js';

/**
 * Bloqueio do contato (bot, automações e follow-up calam) e marca de mensagem ofensiva.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarModeracao(app) {
  registrarRotasDaModeracao(app);
}
