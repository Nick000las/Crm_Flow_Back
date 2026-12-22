/** @file Rotas de equipes, presença e roteamento do atendimento (S3-C01 a S3-C03). Ligado por `atendimento/index.js`. */
import { registrarRotasDoRoteamento } from './controllers/roteamento.controller.js';

/**
 * Filas e membros, presença do atendente, limite de conversas simultâneas e a chave do
 * roteamento por carteira.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRoteamento(app) {
  registrarRotasDoRoteamento(app);
}
