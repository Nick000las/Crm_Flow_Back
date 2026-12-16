/** @file Rotas da pasta notas-internas do atendimento (S2-G03). Ligado por `atendimento/index.js`. */
import { registrarRotasDasNotasInternas } from './controllers/notas-internas.controller.js';

/**
 * Notas internas da conversa e a menção a colega.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarNotasInternas(app) {
  registrarRotasDasNotasInternas(app);
}
