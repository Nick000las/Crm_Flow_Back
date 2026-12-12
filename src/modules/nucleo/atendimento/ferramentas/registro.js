/**
 * @file Rotas da pasta ferramentas do atendimento (S2-A01, C13). Ligado por `atendimento/index.js`.
 */
import { registrarRotasDasFerramentas } from './controllers/ferramentas.controller.js';

/**
 * Liberação das ferramentas do bot por tenant e as sugestões na conversa.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarFerramentas(app) {
  registrarRotasDasFerramentas(app);
}
