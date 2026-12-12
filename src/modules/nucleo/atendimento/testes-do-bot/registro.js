/**
 * @file Rotas da pasta testes-do-bot do atendimento (S2-A16). Ligado por `atendimento/index.js`.
 */
import { registrarRotasDosTestes } from './controllers/testes.controller.js';

/**
 * Casos de teste do bot e publicação pelo dono.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarTestesDoBot(app) {
  registrarRotasDosTestes(app);
}
