/**
 * @file Registro das rotas de configuração do atendimento, chamado pelo `index.js` do módulo.
 */
import { registrarRotasDoBot } from './controllers/bot.controller.js';

/**
 * Registra as rotas de configuração do atendimento (CFG-02: chave do bot).
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarConfiguracao(app) {
  registrarRotasDoBot(app);
}
