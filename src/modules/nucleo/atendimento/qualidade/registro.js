/** @file Rotas da qualidade do número (S3-D04). Ligado por `atendimento/index.js`. */
import { registrarRotasDaQualidade } from './controllers/qualidade.controller.js';

/** @param {import('fastify').FastifyInstance} app */
export function registrarQualidade(app) {
  registrarRotasDaQualidade(app);
}
