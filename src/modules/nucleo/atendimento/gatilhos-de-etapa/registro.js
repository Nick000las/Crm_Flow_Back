/**
 * @file Liga os gatilhos de etapa (S2-A09, C15 v0) ao atendimento: as rotas da tela do dono e o
 * gancho que para o bot quando uma pessoa aprova o bot mover o card para uma etapa que para o bot.
 * O consumidor do C1 roda no worker do atendimento (`processarEventosDasEtapas`).
 */
import { definirGanchoDePausarOBot } from '#modules/nucleo/atendimento/ferramentas/api-do-crm.js';

import { registrarRotasDosGatilhos } from './controllers/gatilhos.controller.js';
import { registrarRotasDoRascunhoDosGatilhos } from './controllers/rascunho-dos-gatilhos.controller.js';
import { definirGanchoDaRotinaPreferida } from './gancho-da-rotina.js';
import { pararOBotPelaAprovacao, rotinaPreferidaDaConversa } from './services/gatilhos.service.js';

/**
 * Os ganchos: a pausa das ferramentas `mover_etapa` e `transferir_para_equipe` (aprovada por uma
 * pessoa) e a rotina preferida da rodada. Chamado pelo servidor HTTP (aprovação no inbox,
 * simulador) e pelo worker (rodada do bot).
 */
export function ligarGanchoDasEtapas() {
  definirGanchoDePausarOBot(pararOBotPelaAprovacao);
  definirGanchoDaRotinaPreferida(rotinaPreferidaDaConversa);
}

/** @param {import('fastify').FastifyInstance} app */
export function registrarGatilhosDeEtapa(app) {
  ligarGanchoDasEtapas();
  registrarRotasDosGatilhos(app);
  registrarRotasDoRascunhoDosGatilhos(app);
}
