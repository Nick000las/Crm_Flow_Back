/** @file Rotas das perguntas sem resposta (S2-C06). Ligado por `conhecimento/registro.js`. */
import { registrarRotasDasLacunas } from './controllers/lacunas.controller.js';

/** @param {import('fastify').FastifyInstance} app */
export function registrarLacunas(app) {
  registrarRotasDasLacunas(app);
}
