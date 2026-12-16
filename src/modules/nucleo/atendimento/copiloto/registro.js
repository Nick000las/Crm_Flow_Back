/** @file Rotas da pasta copiloto do atendimento (S2-G01, S2-G02). Ligado por `atendimento/index.js`. */
import { registrarRotasDoCopiloto } from './controllers/copiloto.controller.js';

/**
 * Rotas do copiloto do atendente: sugestão de resposta, melhorar texto e resumo da conversa.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarCopiloto(app) {
  registrarRotasDoCopiloto(app);
}
