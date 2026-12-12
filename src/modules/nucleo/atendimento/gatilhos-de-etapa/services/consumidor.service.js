/**
 * @file O consumidor do C1 dos gatilhos de etapa (S2-A09, C15 v0): lê os `deal.*` do outbox do CRM
 * pelo cursor próprio (`atendimento_etapas`) e entrega cada evento a `tratarEventoDoCrm`. Roda no
 * worker do atendimento; o core cuida do cursor por tenant, das tentativas e dos falhos.
 * @layer service
 */
import {
  consumidorRegistrado,
  processarConsumidor,
  registrarConsumidor,
} from '#core/eventos/eventos.js';

import { CONSUMIDOR_DAS_ETAPAS } from '../constants.js';
import { tratarEventoDoCrm } from './gatilhos.service.js';

/** Registra o consumidor no processo, uma vez só. Novo começa do "agora" (C1). */
export function registrarConsumidorDasEtapas() {
  if (consumidorRegistrado(CONSUMIDOR_DAS_ETAPAS.NOME)) {
    return;
  }

  registrarConsumidor({
    nome: CONSUMIDOR_DAS_ETAPAS.NOME,
    fonte: CONSUMIDOR_DAS_ETAPAS.FONTE,
    tipos: [...CONSUMIDOR_DAS_ETAPAS.TIPOS],
    handler: tratarEventoDoCrm,
  });
}

/**
 * Uma rodada do consumidor (o worker chama a cada `INTERVALO_MS`).
 *
 * @returns {ReturnType<typeof processarConsumidor>}
 */
export function processarEventosDasEtapas() {
  registrarConsumidorDasEtapas();

  return processarConsumidor(CONSUMIDOR_DAS_ETAPAS.NOME);
}
