/**
 * @file O consumidor do C1 das automações (S2-F01, C15 v1): lê os `deal.*` do outbox do CRM pelo
 * cursor próprio (`automacoes_etapas`) e entrega cada evento ao motor. Roda no worker do
 * atendimento (é ele quem tem o envio do WhatsApp); o core cuida do cursor por tenant, das
 * tentativas e dos falhos. Consumidor novo começa do "agora" (C1): não dispara para o passado.
 * @layer service
 */
import {
  consumidorRegistrado,
  processarConsumidor,
  registrarConsumidor,
} from '#core/eventos/eventos.js';

import { CONSUMIDOR } from '../constants.js';
import { tratarEventoDoCrm } from './motor.service.js';

/** Registra o consumidor no processo, uma vez só. */
export function registrarConsumidorDasAutomacoes() {
  if (consumidorRegistrado(CONSUMIDOR.NOME)) {
    return;
  }

  registrarConsumidor({
    nome: CONSUMIDOR.NOME,
    fonte: CONSUMIDOR.FONTE,
    tipos: [...CONSUMIDOR.TIPOS],
    handler: (evento, ctx) => tratarEventoDoCrm(evento, ctx),
  });
}

/**
 * Uma rodada do consumidor (o worker chama a cada `INTERVALO_MS`).
 *
 * @returns {ReturnType<typeof processarConsumidor>}
 */
export function processarEventosDasAutomacoes() {
  registrarConsumidorDasAutomacoes();

  return processarConsumidor(CONSUMIDOR.NOME);
}
