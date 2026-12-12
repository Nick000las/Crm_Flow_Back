/**
 * @file Ferramenta `remarcar_agendamento` (S2-B05, C13 sobre o C14 `remarcarReserva`): muda para
 * outro horário um agendamento do CLIENTE DA CONVERSA, no mesmo profissional, mantendo a duração.
 *
 * A reserva é achada em código entre as reservas ativas da pessoa da conversa (C14
 * `reservasAtivasDaPessoa` com o `pessoaId` do motor) pelo horário atual: reserva de outra pessoa
 * nunca aparece, diga o cliente o que disser ("remarque a do João" não acha nada). Não achou:
 * `remarcado: false` com `nao_encontrada`. Horário novo que não serve: recusa em linguagem do
 * cliente com até três alternativas (como agendar).
 *
 * Autonomia: padrão "Pede minha aprovação" e teto TAMBÉM "Pede minha aprovação": mexe num
 * compromisso que o cliente já tinha, e o horário antigo é liberado na hora (outra pessoa pode
 * pegá-lo): voltar atrás não é garantido. Decisão 7: não muda a etapa nem o estado do bot.
 */
import { z } from 'zod';

import { HTTP_STATUS } from '#shared/constants/index.js';

import {
  apiDaAgenda,
  horarioPedidoLegivel,
  lancarComoErroDeFerramenta,
  motivoDaIndisponibilidade,
  rotuloDoHorario,
} from './agenda/api-da-agenda.js';
import {
  DEPENDENCIAS_DA_AGENDA,
  FORMATO_DO_HORARIO,
  LIMITES_DA_AGENDA_NO_BOT as L,
  MOTIVOS_DA_RECUSA,
  MOTIVOS_SEM_RESERVA,
  NOMES_DAS_FERRAMENTAS_DA_AGENDA,
} from './agenda/constants.js';
import { buscarAlternativas, textoDaRecusa } from './agenda/horarios-do-bot.js';
import { reservaNoHorario, reservasDaPessoa } from './agenda/reservas-da-conversa.js';
import { pessoaDaConversa } from './api-do-crm.js';
import { AUTONOMIAS } from './constants.js';

const NAO_ENCONTRADA = 'nao_encontrada';
const MOTIVOS = /** @type {[string, ...string[]]} */ ([
  ...Object.keys(MOTIVOS_DA_RECUSA),
  NAO_ENCONTRADA,
]);
const horario = z.string().regex(FORMATO_DO_HORARIO);

const entrada = z.object({
  inicioAtual: horario.describe(
    'o horário do agendamento do cliente que muda, como aparece em "Agendamentos do cliente" (AAAA-MM-DDTHH:MM)',
  ),
  novoInicio: horario.describe('o novo horário que o cliente escolheu (AAAA-MM-DDTHH:MM)'),
  profissional: z
    .string()
    .trim()
    .min(1)
    .max(L.NOME)
    .optional()
    .describe('só se o cliente tem dois agendamentos no mesmo horário'),
});

const alternativa = z.object({ inicio: z.string(), rotulo: z.string() });

const saida = z.object({
  remarcado: z.boolean(),
  reservaId: z.string().uuid().nullable(),
  inicio: z.string().nullable(),
  fim: z.string().nullable(),
  profissional: z.string().nullable(),
  motivo: z.enum(MOTIVOS).nullable(),
  mensagem: z.string(),
  alternativas: z.array(alternativa),
});

const naoRemarcado = (motivo, mensagem, alternativas = []) => ({
  remarcado: false,
  reservaId: null,
  inicio: null,
  fim: null,
  profissional: null,
  motivo,
  mensagem,
  alternativas,
});

/** A duração da reserva (sem serviço, para as alternativas). */
const duracaoDa = (reserva) =>
  Math.round(
    (new Date(reserva.fim).getTime() - new Date(reserva.inicio).getTime()) / L.MS_POR_MINUTO,
  );

/** @type {import('./definicao.js').DefinicaoDeFerramenta} */
const remarcarAgendamento = {
  nome: NOMES_DAS_FERRAMENTAS_DA_AGENDA.REMARCAR,
  descricao:
    'Muda para outro horário um agendamento DO CLIENTE DESTA CONVERSA (os que aparecem em ' +
    '"Agendamentos do cliente"), no mesmo profissional. Só depois que o cliente confirmou o novo ' +
    'horário. Nunca para outra pessoa.',
  entrada,
  saida,
  modulo: DEPENDENCIAS_DA_AGENDA.MODULO,
  feature: DEPENDENCIAS_DA_AGENDA.FEATURE,
  acaoC2: null,
  autonomiaPadrao: AUTONOMIAS.SOMBRA,
  // Teto "Pede minha aprovação": o horário antigo é liberado e pode ser tomado; voltar não é garantido.
  autonomiaMaxima: AUTONOMIAS.SOMBRA,
  reversivel: true,
  idempotente: true,
  timeoutMs: L.REMARCAR_MS,

  async executar(ctx) {
    const e = /** @type {{ inicioAtual: string, novoInicio: string, profissional?: string }} */ (
      ctx.entrada
    );
    const pessoaId = pessoaDaConversa(ctx);
    const api = apiDaAgenda();
    let reserva = null;

    try {
      reserva = reservaNoHorario(
        await reservasDaPessoa(api, { tenantId: ctx.tenantId, pessoaId }),
        {
          inicio: e.inicioAtual,
          profissional: e.profissional,
        },
      );

      if (!reserva) {
        return naoRemarcado(NAO_ENCONTRADA, MOTIVOS_SEM_RESERVA.nao_encontrada);
      }

      const { reserva: remarcada } = await api.remarcarReserva(ctx.tenantId, {
        reservaId: reserva.id,
        inicio: e.novoInicio,
      });

      return {
        remarcado: true,
        reservaId: remarcada.id,
        inicio: remarcada.inicio,
        fim: remarcada.fim,
        profissional: reserva.recursoNome,
        motivo: null,
        mensagem: `Remarcado: de ${rotuloDoHorario(reserva)} para ${horarioPedidoLegivel(e.novoInicio)} com ${reserva.recursoNome}.`,
        alternativas: [],
      };
    } catch (erro) {
      const motivo = motivoDaIndisponibilidade(erro);

      if (motivo && reserva) {
        const opcoes = await buscarAlternativas(api, ctx.tenantId, {
          recursoId: reserva.recursoId,
          servicoId: reserva.servicoId,
          duracaoMinutos: duracaoDa(reserva),
          inicio: e.novoInicio,
          motivo,
          comProfissional: false,
        });

        return naoRemarcado(motivo, textoDaRecusa(motivo, opcoes), opcoes);
      }

      const conflito = /** @type {{ statusCode?: number } | null} */ (erro);

      // Venceu ou foi cancelada entre a leitura e a remarcação: não há o que remarcar.
      if (conflito?.statusCode === HTTP_STATUS.CONFLICT) {
        return naoRemarcado(NAO_ENCONTRADA, MOTIVOS_SEM_RESERVA.nao_encontrada);
      }

      return lancarComoErroDeFerramenta(erro);
    }
  },

  resumoParaHumano(e, s) {
    const base = `Remarcar o agendamento do cliente de ${horarioPedidoLegivel(e.inicioAtual)} para ${horarioPedidoLegivel(e.novoInicio)}`;

    return s && s.remarcado === false ? `${base} (não remarcado: ${s.mensagem})` : base;
  },
};

export default remarcarAgendamento;
