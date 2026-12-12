/**
 * @file Registro das rotas dos lembretes da agenda (S2-B06 e S2-B07), chamado pelo `index.js` do
 * módulo.
 */
import { registrarRotasDosLembretes } from './controllers/lembretes.controller.js';

/** @param {import('fastify').FastifyInstance} app */
export function registrarLembretes(app) {
  registrarRotasDosLembretes(app);
}
