/**
 * @file Monta os eventos da reserva do outbox do C1 (S2-B02, fonte `agenda`): tipo, reserva,
 * chave de idempotência e payload validado (Zod estrito). Só ids, códigos fixos e instantes ISO:
 * nunca nome, telefone ou texto livre. Funções puras: nada aqui grava.
 */
import { z } from 'zod';

import {
  ESTADOS_DA_RESERVA,
  EVENTOS_DA_AGENDA,
  MOTIVOS_DE_CANCELAMENTO,
  ORIGENS_DA_RESERVA,
  VERSAO_DOS_EVENTOS_DA_AGENDA,
} from '../constants.js';

/**
 * @typedef {{ tipo: string, reservaId: string, chave: string, payload: Record<string, string> }}
 *   EventoDaAgenda
 */

const valores = (objeto) => /** @type {[string, ...string[]]} */ (Object.values(objeto));
const id = z.string().uuid();
const instante = z.string().datetime();

const BASE = {
  versao: z.literal(VERSAO_DOS_EVENTOS_DA_AGENDA),
  reservaId: id,
  recursoId: id,
  servicoId: id.optional(),
  pessoaId: id.optional(),
  inicio: instante,
  fim: instante,
};

/** Payload de cada tipo. Chave nova opcional não sobe a versão; tirar ou mudar o sentido, sobe. */
export const PAYLOAD_DO_EVENTO_DA_AGENDA = Object.freeze({
  [EVENTOS_DA_AGENDA.RESERVA_CRIADA]: z
    .object({
      ...BASE,
      estado: z.enum(valores(ESTADOS_DA_RESERVA)),
      origem: z.enum(valores(ORIGENS_DA_RESERVA)),
      expiraEm: instante.optional(),
      criadoPorId: id.optional(),
    })
    .strict(),
  [EVENTOS_DA_AGENDA.RESERVA_CONFIRMADA]: z.object(BASE).strict(),
  [EVENTOS_DA_AGENDA.RESERVA_CONFIRMADA_PELO_CLIENTE]: z.object(BASE).strict(),
  [EVENTOS_DA_AGENDA.RESERVA_REMARCADA]: z
    .object({ ...BASE, inicioAnterior: instante, fimAnterior: instante })
    .strict(),
  [EVENTOS_DA_AGENDA.RESERVA_CANCELADA]: z
    .object({
      ...BASE,
      motivo: z.enum(valores(MOTIVOS_DE_CANCELAMENTO)),
      canceladaPorId: id.optional(),
    })
    .strict(),
});

/** @param {Date | null | undefined} data */
const emIso = (data) => (data ? new Date(data).toISOString() : undefined);

/**
 * Tira o vazio, põe a versão e valida. Payload fora do schema é erro de programação: lança e
 * desfaz a transação de quem grava.
 *
 * @param {string} tipo
 * @param {string} chave
 * @param {Record<string, string | null | undefined>} campos
 * @returns {EventoDaAgenda}
 */
function montar(tipo, chave, campos) {
  const preenchidos = Object.fromEntries(
    Object.entries(campos).filter(([, valor]) => valor !== null && valor !== undefined),
  );
  const payload = PAYLOAD_DO_EVENTO_DA_AGENDA[tipo].parse({
    versao: VERSAO_DOS_EVENTOS_DA_AGENDA,
    ...preenchidos,
  });

  return { tipo, reservaId: payload.reservaId, chave, payload };
}

/** @param {import('../adapters/agenda-reservas.repository.js').ReservaRow} reserva */
const camposDaReserva = (reserva) => ({
  reservaId: reserva.id,
  recursoId: reserva.recurso_id,
  servicoId: reserva.servico_id,
  pessoaId: reserva.pessoa_id,
  inicio: emIso(reserva.inicio),
  fim: emIso(reserva.fim),
});

/** @param {import('../adapters/agenda-reservas.repository.js').ReservaRow} reserva */
export function eventoReservaCriada(reserva) {
  const tipo = EVENTOS_DA_AGENDA.RESERVA_CRIADA;

  return montar(tipo, `${tipo}:${reserva.id}`, {
    ...camposDaReserva(reserva),
    estado: reserva.estado,
    origem: reserva.origem,
    expiraEm: emIso(reserva.expira_em),
    criadoPorId: reserva.criado_por_id,
  });
}

/** @param {import('../adapters/agenda-reservas.repository.js').ReservaRow} reserva */
export function eventoReservaConfirmada(reserva) {
  const tipo = EVENTOS_DA_AGENDA.RESERVA_CONFIRMADA;

  return montar(tipo, `${tipo}:${reserva.id}`, camposDaReserva(reserva));
}

/**
 * S2-B06: o cliente confirmou a presença. A chave leva o horário (remarcar zera a confirmação, e a
 * nova no horário novo é outro fato).
 *
 * @param {import('../adapters/agenda-reservas.repository.js').ReservaRow} reserva
 */
export function eventoReservaConfirmadaPeloCliente(reserva) {
  const tipo = EVENTOS_DA_AGENDA.RESERVA_CONFIRMADA_PELO_CLIENTE;

  return montar(tipo, `${tipo}:${reserva.id}:${emIso(reserva.inicio)}`, camposDaReserva(reserva));
}

/**
 * Cada remarcação é um evento: a chave leva o instante novo.
 *
 * @param {import('../adapters/agenda-reservas.repository.js').ReservaRow} reserva  já remarcada
 * @param {{ inicio: Date, fim: Date }} anterior
 */
export function eventoReservaRemarcada(reserva, anterior) {
  const tipo = EVENTOS_DA_AGENDA.RESERVA_REMARCADA;

  return montar(tipo, `${tipo}:${reserva.id}:${emIso(reserva.inicio)}`, {
    ...camposDaReserva(reserva),
    inicioAnterior: emIso(anterior.inicio),
    fimAnterior: emIso(anterior.fim),
  });
}

/** @param {import('../adapters/agenda-reservas.repository.js').ReservaRow} reserva  já cancelada */
export function eventoReservaCancelada(reserva) {
  const tipo = EVENTOS_DA_AGENDA.RESERVA_CANCELADA;

  return montar(tipo, `${tipo}:${reserva.id}`, {
    ...camposDaReserva(reserva),
    motivo: reserva.motivo_cancelamento,
    canceladaPorId: reserva.cancelada_por_id,
  });
}
