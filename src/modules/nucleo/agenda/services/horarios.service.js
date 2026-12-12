/**
 * @file SERVICE: horários livres de um recurso para um serviço. Reúne o que o banco sabe
 * (expediente, bloqueios, regra AG-06, fuso da empresa) e entrega à função pura
 * `calcularHorariosLivres`. Não cria agendamento: a reserva é o S2-B02.
 */
import { carregarDadosDeHorarios } from './horarios-dados.js';
import { calcularHorariosLivres } from './horarios-livres.js';

/**
 * Horários livres do recurso para o serviço na janela `[de, ate)`.
 *
 * `opcoes.agendamentos` e `opcoes.ocupacoes` são o ponto de encaixe do S2-B02 (reservas) e do
 * S2-B04 (Google Agenda): a agenda ainda não grava agendamentos, então por ora chegam vazios e
 * o resultado só considera expediente, bloqueios e regra.
 *
 * @param {string} tenantId
 * @param {{ recursoId: string, servicoId: string, de: Date, ate: Date,
 *   passoMinutos?: number }} pedido
 * @param {{ agora?: Date, agendamentos?: { inicio: Date, fim: Date, intervaloMinutos?: number }[],
 *   ocupacoes?: { inicio: Date, fim: Date }[] }} [opcoes]
 * @returns {Promise<{ fuso: string, horarios: import('./horarios-livres.js').HorarioLivre[] }>}
 */
export async function listarHorariosLivres(tenantId, pedido, opcoes = {}) {
  const dados = await carregarDadosDeHorarios(tenantId, pedido);
  const horarios = calcularHorariosLivres({
    fuso: dados.fuso,
    janela: { inicio: pedido.de, fim: pedido.ate },
    agora: opcoes.agora ?? new Date(),
    servico: dados.servico,
    expediente: dados.expediente,
    bloqueios: dados.bloqueios,
    agendamentos: opcoes.agendamentos ?? [],
    ocupacoes: opcoes.ocupacoes ?? [],
    regra: dados.regra,
    passoMinutos: pedido.passoMinutos,
  });

  return { fuso: dados.fuso, horarios };
}
