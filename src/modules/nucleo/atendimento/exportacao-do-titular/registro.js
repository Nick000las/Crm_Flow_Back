/**
 * @file Registro das rotas da exportação das conversas de um titular (S2-G11), ligado por `atendimento/index.js`.
 */
import { registrarRotasDaExportacaoDoTitular } from './controllers/exportacao-do-titular.controller.js';

/** @param {import('fastify').FastifyInstance} app */
export function registrarExportacaoDoTitular(app) {
  registrarRotasDaExportacaoDoTitular(app);
}
