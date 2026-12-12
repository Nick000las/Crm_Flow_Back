/**
 * @file Constantes do módulo agenda (S2-B01): chave, flag, papéis, tipos fechados, limites que
 * espelham as migrations 0116 a 0118 e a regra padrão de agendamento (AG-06).
 */
import { PAGINATION, ROLES } from '#shared/constants/index.js';

/** `Module.key` da agenda (`tenant_modules.module_key`). */
export const MODULO_AGENDA = 'agenda';

/** Flags de rollout da agenda (prefixadas pela chave do módulo). */
export const AGENDA_FEATURES = Object.freeze({
  /** Cadastro da agenda: recursos, serviços, expediente, bloqueios e regras (S2-B01). */
  BASE: 'agenda.base',
});

/** Quem configura a agenda; leitura é de qualquer papel do tenant. */
export const PAPEIS_GESTAO_AGENDA = Object.freeze([ROLES.DONO, ROLES.MASTER]);

export const TIPOS_RECURSO = Object.freeze({
  PROFISSIONAL: 'profissional',
  SALA: 'sala',
  UNIDADE: 'unidade',
});

export const TIPOS_BLOQUEIO = Object.freeze({
  FERIAS: 'ferias',
  FERIADO: 'feriado',
  PONTUAL: 'pontual',
});

/** Limites que seguem os CHECKs das migrations 0116 a 0118. */
export const LIMITES_AGENDA = Object.freeze({
  NOME_MAXIMO: 120,
  DESCRICAO_MAXIMA: 2000,
  MOTIVO_MAXIMO: 200,
  DURACAO_MINIMA_MINUTOS: 5,
  DURACAO_MAXIMA_MINUTOS: 1440,
  INTERVALO_MAXIMO_MINUTOS: 480,
  ANTECEDENCIA_MINIMA_MAXIMA_MINUTOS: 525_600,
  ANTECEDENCIA_MAXIMA_DIAS_TETO: 730,
  LIMITE_POR_DIA_TETO: 1000,
  /** Intervalos de expediente aceitos por recurso (7 dias, vários turnos por dia). */
  EXPEDIENTE_INTERVALOS_MAXIMO: 70,
  /** Recursos vinculados a um serviço numa chamada. */
  RECURSOS_POR_SERVICO_MAXIMO: 200,
  BUSCA_MAXIMA: 120,
  POR_PAGINA_PADRAO: PAGINATION.DEFAULT_ITEMS_PER_PAGE,
  POR_PAGINA_MAXIMO: PAGINATION.MAX_ITEMS_PER_PAGE,
  /** Janela máxima da consulta de horários livres. */
  JANELA_MAXIMA_DIAS: 62,
});

/** Constantes de tempo, para o cálculo de horários não carregar número solto. */
export const TEMPO = Object.freeze({
  MS_POR_SEGUNDO: 1000,
  MS_POR_MINUTO: 60_000,
  MS_POR_DIA: 86_400_000,
  MINUTOS_POR_HORA: 60,
  MINUTOS_POR_DIA: 1440,
  DIAS_POR_SEMANA: 7,
  /** Casas de um mês, dia, hora ou minuto numa chave de texto (`2026-03-08`). */
  CASAS_DATA: 2,
});

/** Grade de horários oferecida quando a chamada não pede outra (minutos). */
export const PASSO_MINIMO_MINUTOS = 5;

/**
 * Regra de agendamento (AG-06) quando o tenant ainda não configurou nenhuma: sem antecedência
 * mínima, 90 dias à frente e sem limite por dia. `null` = sem limite.
 */
export const REGRA_PADRAO = Object.freeze({
  antecedenciaMinimaMinutos: 0,
  antecedenciaMaximaDias: 90,
  limitePorDia: null,
});
