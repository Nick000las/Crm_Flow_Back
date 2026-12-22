/**
 * @file Ferramenta `cancelar_agendamento` (S2-B05, C13 sobre o C14 `cancelarReserva`): cancela um
 * agendamento do CLIENTE DA CONVERSA, a pedido dele (motivo `cliente`, autor o BOT).
 *
 * A reserva é achada em código entre as reservas ativas da pessoa da conversa pelo horário:
 * reserva de outra pessoa nunca aparece ("cancele a reserva do João" não acha nada). Não achou:
 * `cancelado: false` com `nao_encontrada`. Cancelar de novo é idempotente na agenda.
 *
 * Retenção (S3-F05): no primeiro pedido o executor recusa com `retencao_oferecida` e o bot oferece
 * remarcar; se o cliente insiste, o pedido segue para a aprovação (`services/retencao.service.js`).
 *
 * Autonomia: `reversivel: false` (teto "Pede minha aprovação", sempre): a reserva cancelada não
 * volta (o C14 não reabre cancelada) e o horário liberado pode ser tomado por outra pessoa.
 * Decisão 7: não muda a etapa nem o estado do bot.
 */
import { z } from 'zod';

import {
  apiDaAgenda,
  horarioPedidoLegivel,
  lancarComoErroDeFerramenta,
  rotuloDoHorario,
} from './agenda/api-da-agenda.js';
import {
  DEPENDENCIAS_DA_AGENDA,
  FORMATO_DO_HORARIO,
  LIMITES_DA_AGENDA_NO_BOT as L,
  MOTIVOS_SEM_RESERVA,
  NOMES_DAS_FERRAMENTAS_DA_AGENDA,
} from './agenda/constants.js';
import { reservaNoHorario, reservasDaPessoa } from './agenda/reservas-da-conversa.js';
import { pessoaDaConversa } from './api-do-crm.js';
import { AUTONOMIAS } from './constants.js';

const NAO_ENCONTRADA = 'nao_encontrada';

const entrada = z.object({
  inicio: z
    .string()
    .regex(FORMATO_DO_HORARIO)
    .describe(
      'o horário do agendamento do cliente, como aparece em "Agendamentos do cliente" (AAAA-MM-DDTHH:MM)',
    ),
  profissional: z
    .string()
    .trim()
    .min(1)
    .max(L.NOME)
    .optional()
    .describe('só se o cliente tem dois agendamentos no mesmo horário'),
  jaOfereciRemarcar: z
    .boolean()
    .optional()
    .describe(
      'true só se você já ofereceu remarcar este horário nesta conversa e o cliente recusou ou insistiu em cancelar',
    ),
});

const saida = z.object({
  cancelado: z.boolean(),
  reservaId: z.string().uuid().nullable(),
  inicio: z.string().nullable(),
  profissional: z.string().nullable(),
  motivo: z.enum([NAO_ENCONTRADA]).nullable(),
  mensagem: z.string(),
});

/** @type {import('./definicao.js').DefinicaoDeFerramenta} */
const cancelarAgendamento = {
  nome: NOMES_DAS_FERRAMENTAS_DA_AGENDA.CANCELAR,
  descricao:
    'Cancela um agendamento DO CLIENTE DESTA CONVERSA (os que aparecem em "Agendamentos do ' +
    'cliente"), quando ele pede para cancelar. Antes, confirme com o cliente qual horário. ' +
    'Nunca para outra pessoa. Se "Agendamentos do cliente" trouxer o roteiro de cancelamento, siga-o.',
  entrada,
  saida,
  modulo: DEPENDENCIAS_DA_AGENDA.MODULO,
  feature: DEPENDENCIAS_DA_AGENDA.FEATURE,
  acaoC2: null,
  autonomiaPadrao: AUTONOMIAS.SOMBRA,
  // Irreversível: cancelada não volta e o horário pode ser tomado. Teto "Pede minha aprovação".
  reversivel: false,
  idempotente: true,
  timeoutMs: L.CANCELAR_MS,

  async executar(ctx) {
    const e = /** @type {{ inicio: string, profissional?: string }} */ (ctx.entrada);
    const pessoaId = pessoaDaConversa(ctx);
    const api = apiDaAgenda();

    try {
      const reserva = reservaNoHorario(
        await reservasDaPessoa(api, { tenantId: ctx.tenantId, pessoaId }),
        { inicio: e.inicio, profissional: e.profissional },
      );

      if (!reserva) {
        return {
          cancelado: false,
          reservaId: null,
          inicio: null,
          profissional: null,
          motivo: NAO_ENCONTRADA,
          mensagem: MOTIVOS_SEM_RESERVA.nao_encontrada,
        };
      }

      await api.cancelarReserva(ctx.tenantId, {
        reservaId: reserva.id,
        motivo: 'cliente',
        canceladaPorId: ctx.ator.usuarioId,
      });

      return {
        cancelado: true,
        reservaId: reserva.id,
        inicio: reserva.inicio,
        profissional: reserva.recursoNome,
        motivo: null,
        mensagem: `Cancelado: ${rotuloDoHorario(reserva)} com ${reserva.recursoNome}.`,
      };
    } catch (erro) {
      return lancarComoErroDeFerramenta(erro);
    }
  },

  resumoParaHumano(e, s) {
    const base = `Cancelar o agendamento do cliente de ${horarioPedidoLegivel(e.inicio)}`;

    return s && s.cancelado === false ? `${base} (não cancelado: ${s.mensagem})` : base;
  },
};

export default cancelarAgendamento;
