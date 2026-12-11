/**
 * @file Fonte de eventos do atendimento para o consumo por cursor do núcleo (C1, S2-E01).
 * @layer service
 */
import {
  lerEventos,
  lerEventosPorIds,
  limparEventos,
  tenantsComEventos,
} from '../adapters/eventos.repository.js';

/**
 * SERVICE: o outbox `atendimento_event` como fonte de eventos do core (C1,
 * `Module.fonteDeEventos`, fonte `atendimento`). Os consumidores (`#core/eventos`) leem por
 * aqui, sem conhecer as tabelas do atendimento. Cada evento sai no formato `EventoCRM`, com
 * `entidade.tipo = 'conversa'`. A limpeza diária do core (worker do CRM) percorre esta fonte
 * junto com as outras.
 *
 * @type {import('#core/types/module.js').FonteDeEventos}
 */
export const fonteDeEventosDoAtendimento = Object.freeze({
  tenantsComEventos,
  ler: lerEventos,
  lerPorIds: lerEventosPorIds,
  limpar: limparEventos,
});
