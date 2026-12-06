/** @file Rotas da pasta inbox do atendimento (Sprint 1). Ligado por `atendimento/index.js`. */
import { registrarRotasDoVinculo } from './controllers/vinculo.controller.js';

/**
 * Rotas do inbox: o vínculo manual da conversa (S1-E06). As demais (lista, mensagens, filtros)
 * entram nas próximas tarefas da pasta.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarInbox(app) {
  registrarRotasDoVinculo(app);
}
