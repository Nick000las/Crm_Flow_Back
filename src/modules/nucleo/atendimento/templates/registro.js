/** @file Rotas da pasta templates do atendimento (Sprint 1). Ligado por `atendimento/index.js`. */
import { registrarRotasDeTemplates } from './controllers/templates.controller.js';

/** @param {import('fastify').FastifyInstance} app */
export function registrarTemplates(app) {
  registrarRotasDeTemplates(app);
}
