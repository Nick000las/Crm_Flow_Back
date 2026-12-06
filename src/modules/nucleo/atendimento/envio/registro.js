/**
 * @file Registro das rotas de envio do atendimento (S1-A02), chamado pelo `index.js` do módulo.
 */
import { registrarRotasDeEnvio } from './controllers/envio.controller.js';

/**
 * Registra as rotas de envio (CAN-01: texto, botões, lista e mídia pelo inbox).
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarEnvio(app) {
  registrarRotasDeEnvio(app);
}
