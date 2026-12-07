/** @file Rotas da pasta inbox do atendimento (Sprint 1). Ligado por `atendimento/index.js`. */
import { registrarRotasDeAtribuicao } from './controllers/atribuicao.controller.js';
import { registrarRotasDoInbox } from './controllers/inbox.controller.js';
import { registrarRotaDaMidia } from './controllers/midia.controller.js';
import { registrarRotasDoVinculo } from './controllers/vinculo.controller.js';

/**
 * Rotas do inbox: a lista de conversas, o cabeçalho e as mensagens (S1-E01), o vínculo manual
 * da conversa (S1-E06) e a mídia de uma mensagem (S1-E05). As demais (filtros com contagem,
 * atribuição) entram nas próximas tarefas da pasta.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarInbox(app) {
  registrarRotasDoInbox(app);
  registrarRotasDoVinculo(app);
  registrarRotaDaMidia(app);
  registrarRotasDeAtribuicao(app);
}
