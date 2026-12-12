/**
 * @file Ferramenta `agendar_horario` (S2-B02, estendida no S2-B05; C13 sobre o C14): reserva o
 * horário que o cliente escolheu para a pessoa da conversa, pela API pública da agenda
 * (`reservarHorario`, idempotente pela chamada), no estado `pendente_confirmacao`: o horário fica
 * seguro por `EXPIRA_PENDENTE_MINUTOS` até o "sim" do cliente (`confirmar_agendamento`); sem o
 * "sim", vence sozinho e volta a ficar livre. A trava contra duplo agendamento é da agenda.
 *
 * A reserva fica vinculada à conversa (0153). Se o bot já segurava outro horário nesta conversa
 * (o cliente mudou de ideia antes de confirmar), a pendente anterior é cancelada.
 *
 * Horário que não serve (ocupado, bloqueado, fora do expediente, passado, em cima da hora, dia
 * cheio) NÃO é falha: a saída diz `agendado: false`, o motivo em linguagem do cliente e até três
 * horários livres próximos.
 *
 * Decisão 7: agendar não muda a etapa do negócio nem o estado do bot (a ferramenta nem fala com
 * o CRM). Autonomia: padrão "Pede minha aprovação", teto "Faz sozinho": a reserva pendente é
 * reversível (vence sozinha ou se cancela, sem nada enviado ao cliente pela ferramenta). No
 * piloto (conversa em modo sombra) vira sugestão de qualquer jeito.
 */
import { z } from 'zod';

import {
  apiDaAgenda,
  horarioPedidoLegivel,
  lancarComoErroDeFerramenta,
  motivoDaIndisponibilidade,
  somarDias,
} from './agenda/api-da-agenda.js';
import {
  DEPENDENCIAS_DA_AGENDA,
  FORMATO_DO_HORARIO,
  LIMITES_DA_AGENDA_NO_BOT as L,
  MOTIVOS_DA_RECUSA,
  NOMES_DAS_FERRAMENTAS_DA_AGENDA,
} from './agenda/constants.js';
import { buscarAlternativas, mesmoHorario, textoDaRecusa } from './agenda/horarios-do-bot.js';
import { outrasPendentesDaConversa, vincularAConversa } from './agenda/reservas-da-conversa.js';
import { pessoaDaConversa } from './api-do-crm.js';
import { AUTONOMIAS, CODIGOS_DA_FERRAMENTA } from './constants.js';
import { ErroDeFerramenta } from './erros.js';

const nome = z.string().trim().min(1).max(L.NOME);
const MOTIVOS = /** @type {[string, ...string[]]} */ (Object.keys(MOTIVOS_DA_RECUSA));
const PENDENTE = 'pendente_confirmacao';

const entrada = z.object({
  servico: nome.optional().describe('o serviço, pelo nome (dá a duração)'),
  profissional: nome
    .optional()
    .describe('o profissional, a sala ou a unidade, pelo nome; sem ele, o primeiro livre'),
  inicio: z
    .string()
    .regex(FORMATO_DO_HORARIO)
    .describe('o horário que o cliente escolheu: AAAA-MM-DDTHH:MM na hora do negócio'),
  duracaoMinutos: z
    .number()
    .int()
    .min(L.DURACAO_MINIMA)
    .max(L.DURACAO_MAXIMA)
    .optional()
    .describe('só sem serviço: quanto tempo o atendimento dura'),
});

const alternativa = z.object({ inicio: z.string(), rotulo: z.string() });

const saida = z.object({
  agendado: z.boolean(),
  reservaId: z.string().uuid().nullable(),
  estado: z.enum([PENDENTE, 'confirmada']).nullable(),
  inicio: z.string().nullable(),
  fim: z.string().nullable(),
  expiraEm: z.string().nullable(),
  profissional: z.string().nullable(),
  motivo: z.enum(MOTIVOS).nullable(),
  mensagem: z.string(),
  alternativas: z.array(alternativa),
});

/**
 * Os ids do pedido; sem serviço e sem duração não há o que reservar.
 *
 * @param {Record<string, any>} api
 * @param {string} tenantId
 * @param {Record<string, any>} e
 */
async function resolverPedido(api, tenantId, e) {
  if (!e.servico && !e.duracaoMinutos) {
    throw new ErroDeFerramenta(CODIGOS_DA_FERRAMENTA.ENTRADA_INVALIDA, { campos: ['servico'] });
  }

  return api.encontrarRecursoEServico(tenantId, {
    recurso: e.profissional ?? null,
    servico: e.servico ?? null,
  });
}

/**
 * Sem profissional pedido: o primeiro (por nome) que atende o serviço e está livre exatamente
 * no horário pedido.
 *
 * @returns {Promise<{ id: string, nome: string } | null>}
 */
async function primeiroLivre(api, tenantId, { servico, e }) {
  const { horarios } = await api.consultarDisponibilidade(tenantId, {
    servicoId: servico?.id,
    duracaoMinutos: servico ? undefined : e.duracaoMinutos,
    de: e.inicio,
    ate: somarDias(e.inicio, 1),
    passoMinutos: L.PASSO_DA_BUSCA_MINUTOS,
  });
  const livre = horarios.find((horario) => mesmoHorario(horario, e.inicio));

  return livre ? { id: livre.recursoId, nome: livre.recursoNome } : null;
}

/** A recusa em linguagem do cliente, com as opções. */
async function recusa(api, tenantId, { recurso, servico, e, motivo }) {
  const opcoes = await buscarAlternativas(api, tenantId, {
    recursoId: recurso?.id,
    servicoId: servico?.id,
    duracaoMinutos: e.duracaoMinutos,
    inicio: e.inicio,
    motivo,
    comProfissional: !recurso,
  });

  return {
    agendado: false,
    reservaId: null,
    estado: null,
    inicio: null,
    fim: null,
    expiraEm: null,
    profissional: null,
    motivo,
    mensagem: textoDaRecusa(motivo, opcoes),
    alternativas: opcoes,
  };
}

/**
 * A pendente anterior desta conversa (outro horário que o cliente trocou) não segura mais nada.
 * Falha aqui não desfaz a reserva nova: a anterior vence sozinha.
 */
async function liberarAnteriores(api, ctx, contexto, reservaId) {
  try {
    const anteriores = await outrasPendentesDaConversa(api, contexto, reservaId);

    for (const anterior of anteriores) {
      await api.cancelarReserva(ctx.tenantId, {
        reservaId: anterior,
        motivo: 'cliente',
        canceladaPorId: ctx.ator.usuarioId,
      });
    }
  } catch {
    // A pendente anterior expira em `EXPIRA_PENDENTE_MINUTOS`.
  }
}

/** @type {import('./definicao.js').DefinicaoDeFerramenta} */
const agendarHorario = {
  nome: NOMES_DAS_FERRAMENTAS_DA_AGENDA.AGENDAR,
  descricao:
    'Reserva na agenda o horário que o cliente escolheu (de preferência um que a consulta ' +
    'mostrou livre) e o segura até ele confirmar. Na mesma resposta, pergunte se pode confirmar ' +
    '(ex.: "posso confirmar quarta às 15h?"); quando o cliente disser sim, peça ' +
    'confirmar_agendamento. Não muda a etapa do negócio.',
  entrada,
  saida,
  modulo: DEPENDENCIAS_DA_AGENDA.MODULO,
  feature: DEPENDENCIAS_DA_AGENDA.FEATURE,
  // Sem ação do C2: a reserva é da agenda, não do CRM; a pessoa entra só pelo id.
  acaoC2: null,
  autonomiaPadrao: AUTONOMIAS.SOMBRA,
  autonomiaMaxima: AUTONOMIAS.AUTONOMO,
  reversivel: true,
  idempotente: true,
  timeoutMs: L.AGENDAR_MS,

  async executar(ctx) {
    const e = /** @type {Record<string, any>} */ (ctx.entrada);
    const pessoaId = pessoaDaConversa(ctx);
    const api = apiDaAgenda();
    let recurso = null;
    let servico = null;

    try {
      ({ recurso, servico } = await resolverPedido(api, ctx.tenantId, e));

      const escolhido = recurso ?? (await primeiroLivre(api, ctx.tenantId, { servico, e }));

      if (!escolhido) {
        return await recusa(api, ctx.tenantId, { recurso, servico, e, motivo: 'ocupado' });
      }

      const { reserva } = await api.reservarHorario(ctx.tenantId, {
        recursoId: escolhido.id,
        servicoId: servico?.id,
        duracaoMinutos: servico ? undefined : e.duracaoMinutos,
        inicio: e.inicio,
        pessoaId,
        origem: 'bot',
        estado: PENDENTE,
        expiraEmMinutos: L.EXPIRA_PENDENTE_MINUTOS,
        chaveDeIdempotencia: `bot:${ctx.chaveIdempotencia}`,
        criadoPorId: ctx.ator.usuarioId,
      });
      const contexto = {
        tenantId: ctx.tenantId,
        conversaId: ctx.conversaId,
        pessoaId,
        chamadaId: ctx.chaveIdempotencia,
      };

      await vincularAConversa(contexto, reserva.id);
      await liberarAnteriores(api, ctx, contexto, reserva.id);

      return {
        agendado: true,
        reservaId: reserva.id,
        estado: reserva.estado,
        inicio: reserva.inicio,
        fim: reserva.fim,
        expiraEm: reserva.expiraEm ?? null,
        profissional: escolhido.nome,
        motivo: null,
        mensagem:
          reserva.estado === PENDENTE
            ? `Reservado aguardando a confirmação do cliente: ${horarioPedidoLegivel(e.inicio)} com ${escolhido.nome}.`
            : `Agendado: ${horarioPedidoLegivel(e.inicio)} com ${escolhido.nome}.`,
        alternativas: [],
      };
    } catch (erro) {
      const motivo = motivoDaIndisponibilidade(erro);

      if (motivo) {
        return recusa(api, ctx.tenantId, { recurso, servico, e, motivo });
      }

      return lancarComoErroDeFerramenta(erro);
    }
  },

  resumoParaHumano(e, s) {
    const o_que = e.servico ? `"${e.servico}"` : 'um horário';
    const com = e.profissional ? ` com ${e.profissional}` : '';
    const base = `Reservar ${o_que}${com} em ${horarioPedidoLegivel(e.inicio)}, aguardando o "sim" do cliente`;

    return s && s.agendado === false ? `${base} (não reservado: ${s.mensagem})` : base;
  },
};

export default agendarHorario;
