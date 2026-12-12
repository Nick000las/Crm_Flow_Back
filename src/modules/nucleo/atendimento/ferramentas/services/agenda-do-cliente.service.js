/**
 * @file A agenda do cliente da conversa para o prompt (S2-B05): lê as próximas reservas ativas da
 * pessoa (C14 `reservasAtivasDaPessoa`) e quais delas o bot reservou nesta conversa (0153), e
 * monta o bloco "Agendamentos do cliente". Só é chamada quando uma ferramenta de agenda que mexe
 * em reserva foi oferecida ao modelo.
 * @layer service
 */
import { listarRemarcacoesPedidas } from '#modules/nucleo/atendimento/lembretes/adapters/lembretes.repository.js';
import { LIMITES_DOS_LEMBRETES } from '#modules/nucleo/atendimento/lembretes/constants.js';

import { listarAgendamentosDaConversa } from '../adapters/agendamentos-do-bot.repository.js';
import { apiDaAgenda } from '../agenda/api-da-agenda.js';
import { LIMITES_DA_AGENDA_NO_BOT as L } from '../agenda/constants.js';
import {
  blocoDaAgendaDoCliente,
  FERRAMENTAS_COM_AGENDA_DO_CLIENTE,
} from '../agenda/prompt-da-agenda.js';

/**
 * Alguma das ferramentas oferecidas mexe em reserva? (só então o bloco entra no prompt).
 *
 * @param {readonly string[]} nomes
 */
export function precisaDaAgendaDoCliente(nomes) {
  return (nomes ?? []).some((nome) => FERRAMENTAS_COM_AGENDA_DO_CLIENTE.includes(nome));
}

/**
 * O bloco do prompt com os agendamentos do cliente, ou `null` sem pessoa na conversa. Lança no
 * erro de leitura (quem chama segue sem o bloco).
 *
 * @param {string} tenantId
 * @param {{ conversaId: string, pessoaId: string | null }} conversa
 * @returns {Promise<string | null>}
 */
export async function lerAgendaDoCliente(tenantId, { conversaId, pessoaId }) {
  if (!pessoaId) {
    return null;
  }

  const [{ fuso, itens }, vinculos, remarcacoes] = await Promise.all([
    apiDaAgenda().reservasAtivasDaPessoa(tenantId, { pessoaId, limite: L.RESERVAS_NO_PROMPT }),
    listarAgendamentosDaConversa(tenantId, { conversaId, limite: L.AGENDAMENTOS_DA_CONVERSA }),
    // S2-B06: reservas que o cliente pediu para remarcar pelo botão do lembrete (últimas 48 h).
    listarRemarcacoesPedidas(tenantId, {
      conversaId,
      desde: new Date(Date.now() - LIMITES_DOS_LEMBRETES.VALIDADE_DO_PEDIDO_DE_REMARCAR_MS),
    }),
  ]);

  return blocoDaAgendaDoCliente({
    fuso,
    itens: itens.filter((item) => item.pessoaId === pessoaId),
    doBotNestaConversa: new Set(vinculos.map((vinculo) => vinculo.reservaId)),
    pediramRemarcar: new Set(remarcacoes),
  });
}
