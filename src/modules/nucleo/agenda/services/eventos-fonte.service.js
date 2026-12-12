/**
 * @file Fonte de eventos da agenda para o consumo por cursor do núcleo (C1, S2-B02).
 * @layer service
 */
import {
  lerEventos,
  lerEventosPorIds,
  limparEventos,
  tenantsComEventos,
} from '../adapters/agenda-eventos.repository.js';

/**
 * SERVICE: o outbox `agenda_event` como fonte de eventos do core (C1, `Module.fonteDeEventos`,
 * fonte `agenda`). Cada evento sai no formato `EventoCRM`, com `entidade.tipo = 'reserva'`. A
 * limpeza diária do core percorre esta fonte junto com as outras.
 *
 * @type {import('#core/types/module.js').FonteDeEventos}
 */
export const fonteDeEventosDaAgenda = Object.freeze({
  tenantsComEventos,
  ler: lerEventos,
  lerPorIds: lerEventosPorIds,
  limpar: limparEventos,
});
