/** @file Rotas da pasta etiquetas do atendimento (S2-A07). Ligado por `atendimento/index.js`. */
import { registrarRotasDasEtiquetas } from './controllers/etiquetas.controller.js';

/**
 * Etiquetas de conversa: o catálogo do tenant e o vínculo com a conversa.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarEtiquetas(app) {
  registrarRotasDasEtiquetas(app);
}
