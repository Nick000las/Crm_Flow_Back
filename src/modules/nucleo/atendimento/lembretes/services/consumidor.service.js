/**
 * @file O consumidor do C1 dos lembretes (S2-B06): lê `agenda.reserva_confirmada`, `_remarcada` e
 * `_cancelada` pelo cursor próprio. A confirmada manda a confirmação ao cliente; a remarcada e a
 * cancelada cancelam o que ainda não saiu. Roda no worker da agenda.
 * @layer service
 */
import {
  consumidorRegistrado,
  processarConsumidor,
  registrarConsumidor,
} from '#core/eventos/eventos.js';

import { CONSUMIDOR_DOS_LEMBRETES, MOTIVOS_DO_LEMBRETE } from '../constants.js';
import {
  cancelarLembretesDaReservaMudada,
  enviarConfirmacaoDaReserva,
} from './lembretes.service.js';

/**
 * O handler do consumidor, com o relógio e o provedor de envio injetáveis (os testes passam os seus).
 *
 * @param {import('./lembretes.service.js').Opcoes} [opcoes]
 * @returns {(evento: import('#core/types/module.js').EventoCRM, ctx: { tenantId: string }) => Promise<void>}
 */
export function criarTratadorDeEventos(opcoes = {}) {
  return async (evento, { tenantId }) => {
    const reservaId = evento.entidade.id;

    if (evento.tipo === 'agenda.reserva_confirmada') {
      await enviarConfirmacaoDaReserva(tenantId, reservaId, opcoes);

      return;
    }

    if (evento.tipo === 'agenda.reserva_remarcada') {
      await cancelarLembretesDaReservaMudada(tenantId, reservaId, {
        motivo: MOTIVOS_DO_LEMBRETE.RESERVA_REMARCADA,
        inicioAnterior: evento.chaves?.inicioAnterior ?? null,
      });

      return;
    }

    await cancelarLembretesDaReservaMudada(tenantId, reservaId, {
      motivo: MOTIVOS_DO_LEMBRETE.RESERVA_CANCELADA,
    });
  };
}

export const tratarEventoDaReserva = criarTratadorDeEventos();

/** Registra o consumidor no processo, uma vez só. Novo começa do "agora" (C1). */
export function registrarConsumidorDosLembretes() {
  if (consumidorRegistrado(CONSUMIDOR_DOS_LEMBRETES.NOME)) {
    return;
  }

  registrarConsumidor({
    nome: CONSUMIDOR_DOS_LEMBRETES.NOME,
    fonte: CONSUMIDOR_DOS_LEMBRETES.FONTE,
    tipos: [...CONSUMIDOR_DOS_LEMBRETES.TIPOS],
    handler: tratarEventoDaReserva,
  });
}

/**
 * Uma rodada do consumidor (o worker chama a cada `INTERVALO_MS`).
 *
 * @returns {ReturnType<typeof processarConsumidor>}
 */
export function processarEventosDosLembretes() {
  registrarConsumidorDosLembretes();

  return processarConsumidor(CONSUMIDOR_DOS_LEMBRETES.NOME);
}
