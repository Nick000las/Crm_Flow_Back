/**
 * @file Rotas da pasta rotinas do atendimento (S2-A02, RESP-05). Ligado por `atendimento/index.js`.
 */
import { registrarRotasDoFluxo } from './controllers/fluxo.controller.js';
import { registrarRotasDasRotinas } from './controllers/rotinas.controller.js';

/**
 * Cadastro das rotinas do bot pelo dono.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotinas(app) {
  registrarRotasDasRotinas(app);
  registrarRotasDoFluxo(app);
}
