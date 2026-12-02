/**
 * @file Fonte de eventos do CRM para o sistema de consumo por cursor do núcleo.
 */
import {
  lerEventos,
  lerEventosPorIds,
  limparEventos,
  tenantsComEventos,
} from '../adapters/crm-outbox.repository.js';
import { agendarLimpezaDiariaDeEventos } from '../adapters/manutencao-queue.adapter.js';

/**
 * SERVICE: o outbox `crm_event` como fonte de eventos do core (C1,
 * `Module.fonteDeEventos`). Os consumidores (`#core/eventos`) leem por aqui,
 * sem conhecer as tabelas do CRM. Cada evento sai no formato `EventoCRM`.
 *
 * @type {import('#core/types/module.js').FonteDeEventos}
 */
export const fonteDeEventosDoCrm = Object.freeze({
  tenantsComEventos,
  ler: lerEventos,
  lerPorIds: lerEventosPorIds,
  limpar: limparEventos,
});

/**
 * Chamado pelo worker ao subir: garante o agendamento diário da limpeza do
 * outbox (`limparEventosProcessados`, `#core/eventos`).
 *
 * @param {string} redisUrl
 */
export function agendarLimpezaDeEventos(redisUrl) {
  return agendarLimpezaDiariaDeEventos(redisUrl);
}
