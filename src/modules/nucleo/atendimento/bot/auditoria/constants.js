/**
 * @file Constantes da auditoria das respostas do bot (S1-D09, SEG-05): quem consulta, página e
 * a situação da aprovação de cada resposta.
 */
import { ROLES } from '#shared/constants/index.js';

/** A auditoria é da gestão: o dono e o suporte (que só lê). */
export const PAPEIS_DA_AUDITORIA = Object.freeze([ROLES.DONO, ROLES.MASTER]);

export const LIMITES_DA_AUDITORIA = Object.freeze({
  PAGINA_PADRAO: 20,
  PAGINA_MAXIMA: 50,
  /** Caracteres do título de uma fonte guardado na rodada. */
  TITULO_DA_FONTE: 160,
  /** S2-C04: o único texto de documento que a tela da fonte mostra (um trecho curto, mascarado). */
  TRECHO_DA_FONTE: 200,
});

/**
 * S2-C04: quem vê de onde veio a resposta do bot. O dono e o operador (na conversa que enxergam);
 * a gestão e o suporte já têm a auditoria completa acima.
 */
export const PAPEIS_DA_FONTE = Object.freeze([ROLES.DONO, ROLES.OPERADOR]);

/** `aprovacao.situacao` de cada item da consulta. */
export const SITUACOES_DA_APROVACAO = Object.freeze({
  /** Saiu sem aprovação por desenho (autopilot e avisos fixos). */
  AUTOMATICA: 'automatica',
  /** A rodada não tinha o que enviar (transbordo sem mensagem). */
  NAO_SE_APLICA: 'nao_se_aplica',
  /** Era rascunho, mas o rascunho não foi gravado: nada saiu. */
  SEM_RASCUNHO: 'sem_rascunho',
  AGUARDANDO: 'aguardando',
  /** O prazo passou e continua esperando uma pessoa (S1-D02). */
  VENCIDA: 'vencida',
  EM_ENVIO: 'em_envio',
  APROVADA: 'aprovada',
  EDITADA: 'editada',
  /** Saiu sem aprovação porque o dono mandou enviar no fim do prazo (S1-D02). */
  ENVIADA_PELO_PRAZO: 'enviada_pelo_prazo',
  ASSUMIDA: 'assumida',
  OBSOLETA: 'obsoleta',
});
