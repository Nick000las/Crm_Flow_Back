/**
 * @file Registro das rotas da linha do tempo da pessoa (E04), ligado por `atendimento/index.js`.
 */
import { registrarRotasDoHistoricoDaPessoa } from './controllers/historico.controller.js';

/** @param {import('fastify').FastifyInstance} app */
export function registrarHistoricoDaPessoa(app) {
  registrarRotasDoHistoricoDaPessoa(app);
}
