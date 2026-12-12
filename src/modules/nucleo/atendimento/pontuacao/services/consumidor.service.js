/**
 * @file O consumidor do C1 da pontuação (S2-E06): lê os eventos da conversa do outbox do
 * atendimento pelo cursor próprio (`atendimento_pontuacao`) e recalcula a nota da pessoa. Roda no
 * worker do atendimento, fora da rodada do bot (custo zero para ela); o core cuida do cursor por
 * tenant, das tentativas e dos falhos.
 * @layer service
 */
import {
  consumidorRegistrado,
  processarConsumidor,
  registrarConsumidor,
} from '#core/eventos/eventos.js';

import { CONSUMIDOR_DA_PONTUACAO } from '../constants.js';
import { tratarEventoDaConversa } from './pontuacao.service.js';

/** Registra o consumidor no processo, uma vez só. Novo começa do "agora" (C1). */
export function registrarConsumidorDaPontuacao() {
  if (consumidorRegistrado(CONSUMIDOR_DA_PONTUACAO.NOME)) {
    return;
  }

  registrarConsumidor({
    nome: CONSUMIDOR_DA_PONTUACAO.NOME,
    fonte: CONSUMIDOR_DA_PONTUACAO.FONTE,
    tipos: [...CONSUMIDOR_DA_PONTUACAO.TIPOS],
    handler: tratarEventoDaConversa,
  });
}

/**
 * Uma rodada do consumidor (o worker chama a cada `INTERVALO_MS`).
 *
 * @returns {ReturnType<typeof processarConsumidor>}
 */
export function processarEventosDaPontuacao() {
  registrarConsumidorDaPontuacao();

  return processarConsumidor(CONSUMIDOR_DA_PONTUACAO.NOME);
}
