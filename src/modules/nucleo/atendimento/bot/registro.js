/** @file Rotas da pasta bot do atendimento (Sprint 1). Ligado por `atendimento/index.js`. */
import { registrarRotasDoRascunho } from './controllers/rascunhos.controller.js';
import { registrarRotasDoSimulador } from './controllers/simulador.controller.js';

/**
 * Rotas do bot: o rascunho do modo sombra no inbox (S1-D01) e o simulador (S1-G06).
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarBot(app) {
  registrarRotasDoRascunho(app);
  registrarRotasDoSimulador(app);
}
