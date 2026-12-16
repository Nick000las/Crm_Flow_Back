/** @file Rotas da pasta respostas-rapidas do atendimento (S2-G03). Ligado por `atendimento/index.js`. */
import { registrarRotasDasRespostasRapidas } from './controllers/respostas-rapidas.controller.js';

/**
 * Respostas rápidas do inbox: o catálogo do tenant, usado pelo "/" do compositor.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRespostasRapidas(app) {
  registrarRotasDasRespostasRapidas(app);
}
