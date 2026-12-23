/**
 * @file Constantes da conferência da configuração do bot ao publicar (S2-AJ10): severidades, as
 * telas para onde cada inconsistência aponta, os códigos de conflito e os limites do resumo
 * gravado na publicação.
 */

/** `bloqueia` impede publicar (tem de ser corrigido); `avisa` pede a confirmação do dono. */
export const SEVERIDADES = Object.freeze({ BLOQUEIA: 'bloqueia', AVISA: 'avisa' });

/** A tela do front onde o dono corrige o item em conflito. */
export const TELAS_DA_CONFERENCIA = Object.freeze({
  ROTINAS: 'rotinas',
  AUTONOMIA: 'autonomia',
  ETAPAS: 'etapas',
  POLITICAS: 'politicas',
});

/** `error.details.codigo` (409) quando a conferência impede ou pede confirmação ao publicar. */
export const CODIGOS_DA_CONFERENCIA = Object.freeze({
  CONFERENCIA_BLOQUEIA: 'CONFERENCIA_BLOQUEIA',
  AVISOS_NAO_CONFIRMADOS: 'AVISOS_NAO_CONFIRMADOS',
  /** Ligar o bot (geral ou canal) com bloqueio na conferência ou caso de ouro reprovado. */
  BOT_NAO_PODE_LIGAR: 'BOT_NAO_PODE_LIGAR',
});

export const LIMITES_DA_CONFERENCIA = Object.freeze({
  /** Inconsistências devolvidas (a lista tem um teto para a resposta não crescer sem limite). */
  INCONSISTENCIAS: 200,
  /** Regras citadas no resumo gravado na publicação. */
  REGRAS_NO_RESUMO: 50,
});

/** Nomes que o dono vê nos textos (as telas se chamam assim). */
export const NOMES_DAS_TELAS = Object.freeze({
  [TELAS_DA_CONFERENCIA.ROTINAS]: 'Rotinas',
  [TELAS_DA_CONFERENCIA.AUTONOMIA]: 'O que o bot pode fazer',
  [TELAS_DA_CONFERENCIA.ETAPAS]: 'Etapas do funil',
  [TELAS_DA_CONFERENCIA.POLITICAS]: 'Sobre a empresa',
});
