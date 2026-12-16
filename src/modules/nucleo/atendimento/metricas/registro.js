/**
 * @file Rotas dos números do atendimento (S2-H01 e S2-H02). Ligado por `atendimento/index.js`.
 */
import { registrarRotasDasMetricas } from './controllers/metricas.controller.js';

/** @param {import('fastify').FastifyInstance} app */
export function registrarMetricas(app) {
  registrarRotasDasMetricas(app);
}
