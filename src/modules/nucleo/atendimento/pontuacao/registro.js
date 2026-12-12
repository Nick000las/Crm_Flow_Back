/**
 * @file Liga a pontuação do lead pela conversa (S2-E06) ao atendimento: a chave de configuração
 * (`CONFIGURACAO_DA_PONTUACAO`, declarada em `Module.configuracoes`) e as rotas da tela do dono.
 * O consumidor do C1 e a varredura da hora rodam no worker do atendimento.
 */
import { registrarRotasDaPontuacao } from './controllers/pontuacao.controller.js';

/** @param {import('fastify').FastifyInstance} app */
export function registrarPontuacao(app) {
  registrarRotasDaPontuacao(app);
}
