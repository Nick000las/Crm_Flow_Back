/**
 * @file O consumidor do C1 da sincronização com o Google (S2-B04): lê os `agenda.reserva_*` do
 * outbox da agenda pelo cursor próprio (`agenda_google`) e marca cada reserva para sincronizar.
 * Não chama o Google (o handler só grava no banco): o core cuida do cursor por tenant, das
 * tentativas e dos falhos. Roda no worker da agenda.
 * @layer service
 */
import {
  consumidorRegistrado,
  processarConsumidor,
  registrarConsumidor,
} from '#core/eventos/eventos.js';

import { CONSUMIDOR_DO_GOOGLE } from '../constants.js';
import { tratarEventoDaAgenda } from './sincronizacao.service.js';

/** Registra o consumidor no processo, uma vez só. Novo começa do "agora" (C1). */
export function registrarConsumidorDoGoogle() {
  if (consumidorRegistrado(CONSUMIDOR_DO_GOOGLE.NOME)) {
    return;
  }

  registrarConsumidor({
    nome: CONSUMIDOR_DO_GOOGLE.NOME,
    fonte: CONSUMIDOR_DO_GOOGLE.FONTE,
    tipos: [...CONSUMIDOR_DO_GOOGLE.TIPOS],
    handler: tratarEventoDaAgenda,
  });
}

/**
 * Uma rodada do consumidor (o worker chama a cada `INTERVALO_MS`).
 *
 * @returns {ReturnType<typeof processarConsumidor>}
 */
export function processarEventosParaOGoogle() {
  registrarConsumidorDoGoogle();

  return processarConsumidor(CONSUMIDOR_DO_GOOGLE.NOME);
}
