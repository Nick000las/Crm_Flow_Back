/** @file Rotas da pasta transbordo do atendimento (Sprint 1). Ligado por `atendimento/index.js`. */
import { registrarRotasDaConfigDoTransbordo } from './controllers/config.controller.js';
import { registrarRotasDoResumo } from './controllers/resumo.controller.js';

/**
 * Rotas do transbordo: a configuração dos gatilhos (S1-D04) e o resumo para o atendente
 * (S1-D05).
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarTransbordo(app) {
  registrarRotasDaConfigDoTransbordo(app);
  registrarRotasDoResumo(app);
}
