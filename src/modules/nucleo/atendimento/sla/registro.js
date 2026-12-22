/** @file Rotas do prazo de primeira resposta (S3-C04, S3-C05). Ligado por `atendimento/index.js`. */
import { registrarRotasDoSla } from './controllers/sla.controller.js';

/** @param {import('fastify').FastifyInstance} app */
export function registrarSla(app) {
  registrarRotasDoSla(app);
}
