/**
 * @file O consumidor do C1 dos lembretes (S2-B06): lê `agenda.reserva_confirmada`, `_remarcada` e
 * `_cancelada` pelo cursor próprio. A confirmada manda a confirmação e a anamnese ao cliente; a remarcada e a
 * cancelada cancelam o que ainda não saiu. Roda no worker da agenda.
 * @layer service
 */
import {
  consumidorRegistrado,
  processarConsumidor,
  registrarConsumidor,
} from '#core/eventos/eventos.js';

import {
  CONSUMIDOR_DA_ANAMNESE_RESPONDIDA,
  CONSUMIDOR_DOS_LEMBRETES,
  MOTIVOS_DO_LEMBRETE,
} from '../constants.js';
import { registrarConsumidorDaAnamnese } from './anamnese-respondida.service.js';
import {
  cancelarLembretesDaReservaMudada,
  enviarAnamneseDaReserva,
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
      await enviarAnamneseDaReserva(tenantId, reservaId, opcoes);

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
 * Uma rodada dos dois consumidores dos lembretes: as reservas (agenda) e a anamnese respondida
 * (CRM). O worker chama a cada `INTERVALO_MS`.
 *
 * @returns {Promise<{ falhas: number, falhos: number }>}
 */
export async function processarEventosDosLembretes() {
  registrarConsumidorDosLembretes();
  registrarConsumidorDaAnamnese();

  const daAgenda = await processarConsumidor(CONSUMIDOR_DOS_LEMBRETES.NOME);
  const doCrm = await processarConsumidor(CONSUMIDOR_DA_ANAMNESE_RESPONDIDA.NOME);

  return { falhas: daAgenda.falhas + doCrm.falhas, falhos: daAgenda.falhos + doCrm.falhos };
}
