/**
 * @file Constantes do transbordo para humano (S1-D04, TRA-01, TRA-02, TRA-12): gatilhos e motivos
 * (espelham os CHECKs da migration 0082), listas padrão de pedido de humano e de palavras de risco,
 * e os limites da configuração do dono.
 */
import { ROLES } from '#shared/constants/index.js';

/** `conversas.transbordo_gatilho` e `transbordos.gatilho` (0082). */
export const GATILHOS_DE_TRANSBORDO = Object.freeze({
  /** TRA-01: o cliente pediu uma pessoa. */
  PEDIDO_DO_CLIENTE: 'pedido_do_cliente',
  /** TRA-02: assunto que o dono manda para humano, ou regra do bot (modelo, IA fora). */
  REGRA: 'regra',
  /** TRA-12: palavra de risco (jurídico, fraude, ameaça). */
  PALAVRA_DE_RISCO: 'palavra_de_risco',
});

/**
 * Motivos que o próprio transbordo decide antes da IA (código fixo, gravado em
 * `rodadas_bot.motivo`, `conversas.transbordo_motivo` e `transbordos.motivo`). Os motivos da
 * rodada (`MOTIVOS_DA_RODADA`: `decisao_do_modelo`, `sem_ia`, `ia_falhou`...) entram como `regra`.
 */
export const MOTIVOS_DE_TRANSBORDO = Object.freeze({
  PEDIDO_DO_CLIENTE: 'pedido_do_cliente',
  PALAVRA_DE_RISCO: 'palavra_de_risco',
  ASSUNTO_DO_DONO: 'assunto_do_dono',
});

/**
 * Expressões padrão de pedido de humano (sem acento, minúsculas). Sempre valem: o dono só
 * acrescenta. Casam como palavra ou frase inteira.
 */
export const PEDIDO_HUMANO_PADRAO = Object.freeze([
  'atendente',
  'humano',
  'falar com uma pessoa',
  'falar com alguem',
  'pessoa de verdade',
  'pessoa real',
  'gerente',
  'supervisor',
]);

/** Palavras de risco padrão (TRA-12). Sempre valem: o dono só acrescenta. */
export const PALAVRAS_DE_RISCO_PADRAO = Object.freeze([
  'procon',
  'reclame aqui',
  'advogado',
  'processar',
  'processo judicial',
  'justica',
  'denuncia',
  'denunciar',
  'policia',
  'delegacia',
  'golpe',
  'fraude',
  'estelionato',
  'chargeback',
  'suicidio',
  'me matar',
]);

/** Limites da configuração (`config_transbordo`). */
export const LIMITES_DO_TRANSBORDO = Object.freeze({
  ITENS_POR_LISTA: 50,
  TERMO_MINIMO: 2,
  TERMO_MAXIMO: 60,
});

/** Quem edita a configuração do transbordo. */
export const PAPEIS_DA_CONFIG_DO_TRANSBORDO = Object.freeze([ROLES.DONO]);
