/**
 * @file Registro das rotas da lista de espera do atendimento (S3-B02), chamado pelo `index.js` do
 * módulo.
 */
import { registrarRotasDaListaDeEspera } from './controllers/lista-de-espera.controller.js';

/** @param {import('fastify').FastifyInstance} app */
export function registrarListaDeEspera(app) {
  registrarRotasDaListaDeEspera(app);
}
