/**
 * @file As reservas que o bot pode tocar numa conversa (S2-B05). Tudo é decidido EM CÓDIGO a
 * partir do contexto do motor (tenant, conversa, pessoa e chamada), nunca do texto do cliente nem
 * do modelo:
 *
 * - remarcar e cancelar só acham reservas da PESSOA da conversa (C14 `reservasAtivasDaPessoa`
 *   pelo `pessoaId` do motor; a reserva de outra pessoa nem aparece);
 * - confirmar só acha a reserva pendente que o bot criou NESTA conversa (vínculo da 0153), ainda
 *   não vencida e criada numa rodada anterior à do "sim".
 */
import {
  listarAgendamentosDaConversa,
  rodadaDaChamada,
  vincularAgendamento,
} from '../adapters/agendamentos-do-bot.repository.js';
import { LIMITES_DA_AGENDA_NO_BOT as L } from './constants.js';
import { mesmoHorario } from './horarios-do-bot.js';

const PENDENTE = 'pendente_confirmacao';

/**
 * @typedef {{ id: string, recursoId: string, recursoNome: string, servicoId: string | null,
 *   servicoNome: string | null, pessoaId: string | null, inicio: string, fim: string,
 *   data: string, hora: string, estado: string, expiraEm: string | null }} ReservaDaPessoa  o
 *   item de `reservasAtivasDaPessoa` (C14)
 * @typedef {{ tenantId: string, conversaId: string, pessoaId: string, chamadaId: string }}
 *   ContextoDaConversa
 */

/** Nome sem diferença de maiúscula e espaço. @param {string} texto */
const nomeLimpo = (texto) => texto.trim().toLocaleLowerCase('pt-BR');

/**
 * As reservas ativas (confirmadas e pendentes não vencidas) da pessoa da conversa.
 *
 * @param {Record<string, any>} api
 * @param {{ tenantId: string, pessoaId: string }} ctx
 * @returns {Promise<ReservaDaPessoa[]>}
 */
export async function reservasDaPessoa(api, { tenantId, pessoaId }) {
  const { itens } = await api.reservasAtivasDaPessoa(tenantId, {
    pessoaId,
    limite: L.RESERVAS_DA_PESSOA,
  });

  return itens.filter((item) => item.pessoaId === pessoaId);
}

/**
 * A reserva da pessoa no horário pedido (e com o profissional, se dito). Mais de uma no mesmo
 * horário sem o profissional: nenhuma (o modelo precisa dizer qual).
 *
 * @param {ReservaDaPessoa[]} reservas
 * @param {{ inicio: string, profissional?: string }} pedido
 * @returns {ReservaDaPessoa | null}
 */
export function reservaNoHorario(reservas, { inicio, profissional }) {
  const achadas = reservas.filter(
    (reserva) =>
      mesmoHorario(reserva, inicio) &&
      (!profissional || nomeLimpo(reserva.recursoNome) === nomeLimpo(profissional)),
  );

  return achadas.length === 1 ? achadas[0] : null;
}

/**
 * Grava que a reserva nasceu nesta conversa (pela chamada do motor).
 *
 * @param {ContextoDaConversa} ctx
 * @param {string} reservaId
 */
export function vincularAConversa(ctx, reservaId) {
  return vincularAgendamento(ctx.tenantId, {
    conversaId: ctx.conversaId,
    chamadaId: ctx.chamadaId,
    reservaId,
  });
}

/**
 * As reservas que o bot criou nesta conversa (as mais recentes), com a rodada de cada uma.
 *
 * @param {ContextoDaConversa} ctx
 */
export async function reservasDoBotNaConversa(ctx) {
  const vinculos = await listarAgendamentosDaConversa(ctx.tenantId, {
    conversaId: ctx.conversaId,
    limite: L.AGENDAMENTOS_DA_CONVERSA,
  });

  return new Map(vinculos.map((vinculo) => [vinculo.reservaId, vinculo]));
}

/**
 * A reserva pendente que o "sim" do cliente confirma: criada pelo bot nesta conversa, da pessoa
 * da conversa, ainda segurando o horário, numa rodada anterior à da chamada que confirma, e no
 * horário pedido (se dito). A mais recente vale.
 *
 * @param {Record<string, any>} api
 * @param {ContextoDaConversa} ctx
 * @param {{ inicio?: string }} pedido
 * @returns {Promise<{ reserva: ReservaDaPessoa } | { motivo: 'sem_reserva_pendente' |
 *   'expirada' | 'mesma_rodada' }>}
 */
export async function pendenteParaConfirmar(api, ctx, { inicio }) {
  const [doBot, daPessoa, rodadaAtual] = await Promise.all([
    reservasDoBotNaConversa(ctx),
    reservasDaPessoa(api, ctx),
    rodadaDaChamada(ctx.tenantId, { conversaId: ctx.conversaId, chamadaId: ctx.chamadaId }),
  ]);
  const pendentes = daPessoa
    .filter((reserva) => reserva.estado === PENDENTE && doBot.has(reserva.id))
    .filter((reserva) => !inicio || mesmoHorario(reserva, inicio))
    .sort((a, b) => doBot.get(b.id).criadoEm.getTime() - doBot.get(a.id).criadoEm.getTime());

  if (pendentes.length === 0) {
    return { motivo: (await algumaVencida(api, ctx, doBot)) ? 'expirada' : 'sem_reserva_pendente' };
  }

  const deAntes = pendentes.find(
    (reserva) => !rodadaAtual || doBot.get(reserva.id).rodadaId !== rodadaAtual,
  );

  return deAntes ? { reserva: deAntes } : { motivo: 'mesma_rodada' };
}

/**
 * A última reserva do bot nesta conversa venceu sem o "sim"? (para dizer "expirou" em vez de
 * "não há reserva"). Erro na leitura: não.
 *
 * @param {Record<string, any>} api
 * @param {ContextoDaConversa} ctx
 * @param {Map<string, { reservaId: string }>} doBot
 */
async function algumaVencida(api, ctx, doBot) {
  const [ultima] = doBot.keys();

  if (!ultima) {
    return false;
  }

  try {
    const reserva = await api.obterReserva(ctx.tenantId, ultima);

    return (
      reserva.pessoaId === ctx.pessoaId &&
      (reserva.motivoCancelamento === 'expirada' ||
        (reserva.estado === PENDENTE && new Date(reserva.expiraEm) <= new Date()))
    );
  } catch {
    return false;
  }
}

/**
 * As outras pendentes do bot nesta conversa (o cliente escolheu outro horário): ids para cancelar.
 *
 * @param {Record<string, any>} api
 * @param {ContextoDaConversa} ctx
 * @param {string} manter  a reserva nova
 */
export async function outrasPendentesDaConversa(api, ctx, manter) {
  const [doBot, daPessoa] = await Promise.all([
    reservasDoBotNaConversa(ctx),
    reservasDaPessoa(api, ctx),
  ]);

  return daPessoa
    .filter((reserva) => reserva.estado === PENDENTE && reserva.id !== manter)
    .filter((reserva) => doBot.has(reserva.id))
    .map((reserva) => reserva.id);
}
