/**
 * @file Constantes do core do tenant.
 */

/** Avisos da conta por e-mail (M6): fim do trial e mudança de status. */
export const AVISOS_DA_CONTA = Object.freeze({
  DIAS_ANTES_DO_FIM_DO_TRIAL: 3,
  // O aviso do trial sai a partir desta hora, no fuso do tenant.
  HORA_LOCAL: 8,
  INTERVALO_DO_JOB_MS: 15 * 60_000,
});
