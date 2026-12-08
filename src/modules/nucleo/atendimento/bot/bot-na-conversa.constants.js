/**
 * @file Constantes do bot na conversa (S1-D07, TRA-06, TRA-07, TRA-13): devolver ao bot, bot
 * calado com humano na conversa e pausa com prazo (espelham os CHECKs da migration 0083).
 */
import { ROLES } from '#shared/constants/index.js';

/** Pausa mais curta, em minutos. */
const MINUTOS_MINIMO = 5;

/** Sete dias: pausa esquecida deixa o bot calado, que é o lado seguro, mas não para sempre. */
const MINUTOS_MAXIMO = 10_080;

/** Pausar o bot na conversa: prazo em minutos (modo `desativado` com prazo, 0083). */
export const PAUSA_DO_BOT = Object.freeze({ MINUTOS_MINIMO, MINUTOS_MAXIMO });

/** A cada minuto. */
const INTERVALO_DA_RETOMADA_MS = 60_000;

/** Conversas por tenant a cada varredura. */
const LOTE_DA_RETOMADA = 200;

/** Varredura do worker que devolve o modo de antes às pausas vencidas. */
export const RETOMADA_DAS_PAUSAS = Object.freeze({
  INTERVALO_MS: INTERVALO_DA_RETOMADA_MS,
  LOTE: LOTE_DA_RETOMADA,
});

/**
 * Por que o bot está calado na conversa (`motivo` do estado; nunca texto da conversa), na
 * ordem em que a tela mostra.
 */
export const MOTIVOS_DO_BOT_CALADO = Object.freeze({
  CONVERSA_RESOLVIDA: 'conversa_resolvida',
  /** Pausado por uma pessoa, com prazo (TRA-13). */
  PAUSADO: 'pausado',
  /** `modo_ia = desativado` sem prazo (não volta sozinho). */
  DESATIVADO: 'desativado',
  /** Anti-loop (S1-C11, `pausas_bot`). */
  PAUSADO_POR_LOOP: 'pausado_por_loop',
  /** Transbordo pendente (S1-D04, `aguardando_humano_desde`). */
  AGUARDANDO_HUMANO: 'aguardando_humano',
  /** Uma pessoa respondeu na conversa depois da última devolução (TRA-07). */
  HUMANO_NA_CONVERSA: 'humano_na_conversa',
});

/** `details.codigo` do 409 das ações sobre o bot na conversa. */
export const CONFLITOS_DO_BOT_NA_CONVERSA = Object.freeze({
  CONVERSA_RESOLVIDA: 'conversa_resolvida',
  /** `desativado` sem prazo: não há modo para onde voltar. */
  BOT_DESATIVADO: 'bot_desativado',
});

/** Ler o estado: a equipe do inbox. Devolver e pausar: DONO e OPERADOR (MASTER só lê). */
export const PAPEIS_QUE_MUDAM_O_BOT = Object.freeze([ROLES.DONO, ROLES.OPERADOR]);
