/**
 * @file Liga a pesquisa de satisfação (S2-F04) ao atendimento: a chave de configuração
 * (`CONFIGURACAO_DA_PESQUISA`, declarada em `Module.configuracoes`) e as rotas. O consumidor do C1
 * roda no worker do atendimento; a captura da nota, na entrada (`entrada.service.js`).
 */
import { registrarRotasDaPesquisa } from './controllers/pesquisa.controller.js';

/** @param {import('fastify').FastifyInstance} app */
export function registrarPesquisaDeSatisfacao(app) {
  registrarRotasDaPesquisa(app);
}
