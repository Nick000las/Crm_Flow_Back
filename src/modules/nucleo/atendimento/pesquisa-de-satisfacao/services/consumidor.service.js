/**
 * @file O consumidor do C1 da pesquisa de satisfação (S2-F04): lê `conversa.resolvida` do outbox
 * do atendimento pelo cursor próprio e manda a pergunta (uma por conversa). Roda no worker do
 * atendimento; o core cuida do cursor por tenant, das tentativas e dos falhos.
 * @layer service
 */
import {
  consumidorRegistrado,
  processarConsumidor,
  registrarConsumidor,
} from '#core/eventos/eventos.js';

import { CONSUMIDOR_DA_PESQUISA } from '../constants.js';
import { tratarConversaResolvida } from './pesquisa.service.js';

/** Registra o consumidor no processo, uma vez só. Novo começa do "agora" (C1). */
export function registrarConsumidorDaPesquisa() {
  if (consumidorRegistrado(CONSUMIDOR_DA_PESQUISA.NOME)) {
    return;
  }

  registrarConsumidor({
    nome: CONSUMIDOR_DA_PESQUISA.NOME,
    fonte: CONSUMIDOR_DA_PESQUISA.FONTE,
    tipos: [...CONSUMIDOR_DA_PESQUISA.TIPOS],
    handler: tratarConversaResolvida,
  });
}

/**
 * Uma rodada do consumidor (o worker chama a cada `INTERVALO_MS`).
 *
 * @returns {ReturnType<typeof processarConsumidor>}
 */
export function processarEventosDaPesquisa() {
  registrarConsumidorDaPesquisa();

  return processarConsumidor(CONSUMIDOR_DA_PESQUISA.NOME);
}
