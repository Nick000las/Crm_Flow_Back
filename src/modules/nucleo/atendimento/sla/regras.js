/**
 * @file Regras puras do prazo (S3-C04, S3-C05): quando a espera fica perto e estoura, e quando a
 * conversa deve ser reencaminhada. Nada aqui lê ou grava.
 */
import { somarMinutosAbertos } from '#modules/nucleo/atendimento/conhecimento/horario.js';

import { FRACAO_DE_PERTO } from './constants.js';

/**
 * @typedef {import('#modules/nucleo/atendimento/conhecimento/horario.js').HorarioDeAtendimento} Horario
 * @typedef {{
 *   conversaId: string, desde: Date, responsavelId: string | null, atribuidaEm: Date | null,
 *   reencaminhamentos: number, anteriores: string[],
 * }} Espera
 */

/**
 * A espera começou depois de o prazo ser ligado?
 *
 * @param {{ desde: Date }} espera
 * @param {{ prazoMinutos: number | null, ativoDesde: Date | null }} config
 */
export function contaNoPrazo(espera, config) {
  return Boolean(config.prazoMinutos && config.ativoDesde && espera.desde >= config.ativoDesde);
}

/**
 * Os instantes "perto" e "estourado" da espera, em minutos de atendimento.
 *
 * @param {Horario | null} horario
 * @param {Date} desde
 * @param {number} prazoMinutos
 */
export function prazosDaEspera(horario, desde, prazoMinutos) {
  return {
    pertoEm: somarMinutosAbertos(horario, desde, Math.ceil(prazoMinutos * FRACAO_DE_PERTO)),
    prazoEm: somarMinutosAbertos(horario, desde, prazoMinutos),
  };
}

/**
 * Reencaminhar agora? Só quem tem dono, com o limite não atingido, e com o prazo INTEIRO vencido
 * desde o mais recente entre: o começo da espera, a entrega ao dono atual e a hora em que o dono
 * ligou o reencaminhamento. Assim quem acabou de receber tem o prazo todo.
 *
 * @param {Espera} espera
 * @param {{
 *   prazoMinutos: number | null, ativoDesde: Date | null, reencaminhar: boolean,
 *   maxReencaminhamentos: number, reencaminharDesde: Date | null,
 * }} config
 * @param {Horario | null} horario
 * @param {Date} agora
 */
export function deveReencaminhar(espera, config, horario, agora) {
  if (
    !config.reencaminhar ||
    !config.reencaminharDesde ||
    !contaNoPrazo(espera, config) ||
    !espera.responsavelId ||
    espera.reencaminhamentos >= config.maxReencaminhamentos
  ) {
    return false;
  }

  const base = new Date(
    Math.max(
      espera.desde.getTime(),
      espera.atribuidaEm?.getTime() ?? 0,
      config.reencaminharDesde.getTime(),
    ),
  );
  const vence = somarMinutosAbertos(horario, base, /** @type {number} */ (config.prazoMinutos));

  return vence !== null && vence <= agora;
}
