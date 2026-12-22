/** @file Rotas do expurgo das conversas antigas (S3-F03). Ligado por `atendimento/index.js`. */
import { registrarRotasDoExpurgo } from './controllers/expurgo.controller.js';

/** @param {import('fastify').FastifyInstance} app */
export function registrarExpurgo(app) {
  registrarRotasDoExpurgo(app);
}
