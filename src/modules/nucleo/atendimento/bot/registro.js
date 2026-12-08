/** @file Rotas da pasta bot do atendimento (Sprint 1). Ligado por `atendimento/index.js`. */
import { registrarRotasDaAuditoria } from './auditoria/controllers/auditoria.controller.js';
import { registrarRotasDoBotNaConversa } from './controllers/bot-na-conversa.controller.js';
import { registrarRotasDoRascunho } from './controllers/rascunhos.controller.js';
import { registrarRotasDoSimulador } from './controllers/simulador.controller.js';
import { registrarRotasDoPrazo } from './prazo/controllers/prazo.controller.js';

/**
 * Rotas do bot: o rascunho do modo sombra no inbox (S1-D01), o simulador (S1-G06), o bot na
 * conversa: devolver e pausar (S1-D07), o prazo de aprovação (S1-D02) e a auditoria das
 * respostas (S1-D09).
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarBot(app) {
  registrarRotasDoRascunho(app);
  registrarRotasDoSimulador(app);
  registrarRotasDoBotNaConversa(app);
  registrarRotasDoPrazo(app);
  registrarRotasDaAuditoria(app);
}
