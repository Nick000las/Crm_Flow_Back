/**
 * @file Constantes dos números do atendimento (S2-H01 e S2-H02): quem vê, o período e os limites.
 */
import { ROLES } from '#shared/constants/index.js';

/** Quem vê os números: a gestão (DONO) e a equipe da plataforma (MASTER). */
export const PAPEIS_DAS_METRICAS = Object.freeze([ROLES.DONO, ROLES.MASTER]);

/** `AAAA-MM-DD`: o dia no fuso da empresa. */
export const FORMATO_DO_DIA = /^\d{4}-\d{2}-\d{2}$/;

export const LIMITES_DAS_METRICAS = Object.freeze({
  /** Período padrão: os últimos 30 dias, incluindo hoje. */
  DIAS_PADRAO: 30,
  /** Maior período aceito (dias corridos, as duas pontas incluídas). */
  DIAS_MAXIMOS: 366,
  /** Motivos de transbordo devolvidos (os mais frequentes). */
  MOTIVOS_MAXIMOS: 20,
});

/** Receita influenciada (MET-07): o bot falou com a pessoa até N dias antes do ganho. */
export const JANELA_DE_INFLUENCIA_DIAS = 30;

/** Etapas do funil da conversa (MET-13), em ordem: cada uma exige a anterior. */
export const ETAPAS_DO_FUNIL = Object.freeze([
  'iniciada',
  'qualificada',
  'agendada_ou_orcada',
  'ganha',
]);

export const MS_POR_DIA = 24 * 60 * 60 * 1_000;
export const HORAS_DO_DIA = 24;
export const CASAS_DA_TAXA = 1_000;
export const CASAS_DO_TEMPO = 10;
/** Tamanho de `AAAA-MM-DD`. */
export const TAMANHO_DO_DIA = 10;
