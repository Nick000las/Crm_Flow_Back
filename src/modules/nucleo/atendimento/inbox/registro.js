/** @file Rotas da pasta inbox do atendimento (Sprint 1). Ligado por `atendimento/index.js`. */
import { registrarRotasDoInbox } from './controllers/inbox.controller.js';
import { registrarRotasDoVinculo } from './controllers/vinculo.controller.js';

/**
 * Rotas do inbox: a lista de conversas, o cabeçalho e as mensagens (S1-E01) e o vínculo manual
 * da conversa (S1-E06). As demais (filtros com contagem, atribuição) entram nas próximas
 * tarefas da pasta.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarInbox(app) {
  registrarRotasDoInbox(app);
  registrarRotasDoVinculo(app);
}
