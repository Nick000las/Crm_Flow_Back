/**
 * @file SERVICE: horários livres de um recurso para um serviço. Reúne o que o banco sabe
 * (expediente, bloqueios, regra AG-06, fuso da empresa) e entrega à função pura
 * `calcularHorariosLivres`. Não cria agendamento: a reserva é o S2-B02 (`reservas.service.js`), e
 * as reservas ativas do recurso já entram aqui como agendamentos.
 */
import { listarReservasAtivas } from '../adapters/agenda-reservas.repository.js';
import { TEMPO } from '../constants.js';
import { ocupacoesDoGoogle } from '../google/services/ocupacao.service.js';
import { comoAgendamento, janelaDeLeitura } from './disponibilidade.service.js';
import { carregarDadosDeHorarios } from './horarios-dados.js';
import { calcularHorariosLivres } from './horarios-livres.js';

/**
 * Horários livres do recurso para o serviço na janela `[de, ate)`.
 *
 * As reservas ativas do recurso (S2-B02: confirmadas e pendentes não vencidas em `agora`) são
 * lidas aqui; `opcoes.agendamentos` soma outras e `opcoes.ocupacoes` soma ocupações externas; o ocupado do
 * Google Calendar vinculado (S2-B04) já entra sozinho.
 *
 * @param {string} tenantId
 * @param {{ recursoId: string, servicoId: string, de: Date, ate: Date,
 *   passoMinutos?: number }} pedido
 * @param {{ agora?: Date, agendamentos?: { inicio: Date, fim: Date, intervaloMinutos?: number }[],
 *   ocupacoes?: { inicio: Date, fim: Date }[] }} [opcoes]
 * @returns {Promise<{ fuso: string, horarios: import('./horarios-livres.js').HorarioLivre[],
 *   avisos?: string[] }>}
 */
export async function listarHorariosLivres(tenantId, pedido, opcoes = {}) {
  const dados = await carregarDadosDeHorarios(tenantId, pedido);
  const agora = opcoes.agora ?? new Date();
  const reservas = await listarReservasAtivas(null, tenantId, {
    recursoIds: [pedido.recursoId],
    ...janelaDeLeitura(pedido.de.getTime(), pedido.ate.getTime()),
    agora,
  });
  // S2-B04: o ocupado do Google Calendar vinculado ao recurso entra como ocupação externa.
  const doGoogle = await ocupacoesDoGoogle(tenantId, pedido.recursoId, {
    de: new Date(pedido.de.getTime() - TEMPO.MS_POR_DIA),
    ate: new Date(pedido.ate.getTime() + TEMPO.MS_POR_DIA),
  });
  const horarios = calcularHorariosLivres({
    fuso: dados.fuso,
    janela: { inicio: pedido.de, fim: pedido.ate },
    agora,
    servico: dados.servico,
    expediente: dados.expediente,
    bloqueios: dados.bloqueios,
    agendamentos: [...reservas.map(comoAgendamento), ...(opcoes.agendamentos ?? [])],
    ocupacoes: [...doGoogle.ocupacoes, ...(opcoes.ocupacoes ?? [])],
    regra: dados.regra,
    passoMinutos: pedido.passoMinutos,
  });

  return doGoogle.avisos.length > 0
    ? { fuso: dados.fuso, horarios, avisos: doGoogle.avisos }
    : { fuso: dados.fuso, horarios };
}
