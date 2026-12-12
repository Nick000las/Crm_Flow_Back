/** @file Registro das rotas da biblioteca de arquivos enviáveis (S2-D01), chamado pelo `index.js` do módulo. */
import { registrarRotasDeArquivosEnviaveis } from './controllers/arquivos-enviaveis.controller.js';

/** @param {import('fastify').FastifyInstance} app */
export function registrarArquivosEnviaveis(app) {
  registrarRotasDeArquivosEnviaveis(app);
}
