/**
 * @file Ferramenta `confirmar_agendamento` (S2-B05, C13 sobre o C14 `confirmarReserva`): depois
 * do "sim" explícito do cliente, confirma a reserva pendente que o bot fez NESTA conversa.
 *
 * O modelo só indica que o cliente disse sim (e, se quiser, o horário). Quem escolhe a reserva é
 * o código: criada pelo bot nesta conversa (vínculo da 0153), da pessoa da conversa, ainda não
 * vencida e criada numa rodada ANTERIOR à do "sim" (o bot não reserva e confirma na mesma
 * resposta). Nada do texto do cliente escolhe reserva, pessoa ou horário.
 *
 * Sem reserva pendente, vencida ou da mesma rodada NÃO é falha: a saída diz `confirmado: false`
 * com o motivo e o que fazer (consultar e oferecer de novo). Confirmar duas vezes (aprovações ou
 * jobs simultâneos) confirma uma só: a agenda trava a linha e devolve `mudou: false` na segunda.
 *
 * Autonomia: padrão "Pede minha aprovação", teto "Faz sozinho". Reversível: a confirmada se
 * cancela (C14), devolvendo o horário; a ferramenta não envia nada ao cliente. Decisão 7: não
 * muda a etapa do negócio nem o estado do bot.
 */
import { z } from 'zod';

import { HTTP_STATUS } from '#shared/constants/index.js';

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
import { pendenteParaConfirmar } from './agenda/reservas-da-conversa.js';
import { pessoaDaConversa } from './api-do-crm.js';
import { AUTONOMIAS } from './constants.js';

const MOTIVOS = /** @type {const} */ (['sem_reserva_pendente', 'expirada', 'mesma_rodada']);

const entrada = z.object({
  inicio: z
    .string()
    .regex(FORMATO_DO_HORARIO)
    .optional()
    .describe('o horário reservado que o cliente confirmou (AAAA-MM-DDTHH:MM); sem ele, o último'),
});

const saida = z.object({
  confirmado: z.boolean(),
  reservaId: z.string().uuid().nullable(),
  inicio: z.string().nullable(),
  fim: z.string().nullable(),
  profissional: z.string().nullable(),
  motivo: z.enum(MOTIVOS).nullable(),
  mensagem: z.string(),
});

/** @param {(typeof MOTIVOS)[number]} motivo */
const semConfirmar = (motivo) => ({
  confirmado: false,
  reservaId: null,
  inicio: null,
  fim: null,
  profissional: null,
  motivo,
  mensagem: MOTIVOS_SEM_RESERVA[motivo],
});

/** O 409 da agenda (`expirada`, `cancelada`) → o motivo da saída; outro erro: `null`. */
function motivoDoConflito(erro) {
  const e = /** @type {{ statusCode?: number, details?: { motivo?: unknown } } | null} */ (erro);

  if (e?.statusCode !== HTTP_STATUS.CONFLICT) {
    return null;
  }

  return e.details?.motivo === 'expirada' ? 'expirada' : 'sem_reserva_pendente';
}

/** @type {import('./definicao.js').DefinicaoDeFerramenta} */
const confirmarAgendamento = {
  nome: NOMES_DAS_FERRAMENTAS_DA_AGENDA.CONFIRMAR,
  descricao:
    'Confirma o horário que você reservou com agendar_horario nesta conversa. Só peça depois ' +
    'que o cliente respondeu "sim" (ou equivalente claro) à pergunta de confirmação, numa ' +
    'mensagem nova. Não use para outra pessoa nem para horário que não foi reservado aqui.',
  entrada,
  saida,
  modulo: DEPENDENCIAS_DA_AGENDA.MODULO,
  feature: DEPENDENCIAS_DA_AGENDA.FEATURE,
  acaoC2: null,
  autonomiaPadrao: AUTONOMIAS.SOMBRA,
  autonomiaMaxima: AUTONOMIAS.AUTONOMO,
  reversivel: true,
  idempotente: true,
  timeoutMs: L.CONFIRMAR_MS,

  async executar(ctx) {
    const e = /** @type {{ inicio?: string }} */ (ctx.entrada);
    const pessoaId = pessoaDaConversa(ctx);
    const api = apiDaAgenda();

    try {
      const achada = await pendenteParaConfirmar(
        api,
        {
          tenantId: ctx.tenantId,
          conversaId: ctx.conversaId,
          pessoaId,
          chamadaId: ctx.chaveIdempotencia,
        },
        { inicio: e.inicio },
      );

      if (!('reserva' in achada)) {
        return semConfirmar(achada.motivo);
      }

      const { reserva } = await api.confirmarReserva(ctx.tenantId, {
        reservaId: achada.reserva.id,
      });

      return {
        confirmado: true,
        reservaId: reserva.id,
        inicio: reserva.inicio,
        fim: reserva.fim,
        profissional: achada.reserva.recursoNome,
        motivo: null,
        mensagem: `Confirmado: ${rotuloDoHorario(achada.reserva)} com ${achada.reserva.recursoNome}.`,
      };
    } catch (erro) {
      const motivo = motivoDoConflito(erro);

      return motivo ? semConfirmar(motivo) : lancarComoErroDeFerramenta(erro);
    }
  },

  resumoParaHumano(e, s) {
    const quando = e.inicio ? ` de ${horarioPedidoLegivel(e.inicio)}` : '';
    const base = `Confirmar o horário reservado${quando} (o cliente disse "sim")`;

    return s && s.confirmado === false ? `${base} (não confirmado: ${s.mensagem})` : base;
  },
};

export default confirmarAgendamento;
