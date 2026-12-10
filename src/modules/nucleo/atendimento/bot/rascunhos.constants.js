/**
 * @file Constantes do rascunho do modo sombra (S1-D01, SOM-01, SOM-02): estados e motivos
 * (espelham os CHECKs da migration 0080), códigos de conflito e limites.
 */
import { ROLES } from '#shared/constants/index.js';

/** `rascunhos_bot.estado` (0080). */
export const ESTADOS_DO_RASCUNHO = Object.freeze({
  PENDENTE: 'pendente',
  ENVIANDO: 'enviando',
  APROVADO: 'aprovado',
  EDITADO: 'editado',
  ASSUMIDO: 'assumido',
  OBSOLETO: 'obsoleto',
  /** O prazo passou sem aprovação (S1-D02, 0081): continua esperando uma pessoa. */
  VENCIDO: 'vencido',
});

/** Estados em que a pessoa ainda decide (um por conversa, índice da 0081). */
export const ESTADOS_EM_ABERTO = Object.freeze(['pendente', 'vencido']);

/** `rascunhos_bot.motivo` do rascunho obsoleto. */
export const MOTIVOS_DO_RASCUNHO_OBSOLETO = Object.freeze({
  /** O cliente escreveu de novo antes da aprovação. */
  NOVA_MENSAGEM: 'nova_mensagem',
  /** A equipe respondeu à mão antes da aprovação. */
  RESPOSTA_MANUAL: 'resposta_manual',
  /** O bot redigiu um rascunho mais novo na conversa. */
  SUBSTITUIDO: 'substituido',
});

/** `details.codigo` do 409 das ações sobre o rascunho. */
export const CONFLITOS_DO_RASCUNHO = Object.freeze({
  /** Já aprovado, editado, assumido ou em envio (clique duplo, outra pessoa). */
  JA_DECIDIDO: 'rascunho_ja_decidido',
  /** O cliente escreveu de novo (ou a equipe respondeu) depois do rascunho. */
  OBSOLETO: 'rascunho_obsoleto',
  /** O texto redigido não existe mais (titular anonimizado): só editando. */
  SEM_TEXTO: 'rascunho_sem_texto',
});

/**
 * `details.codigo` do 503 (`QUEUE_UNAVAILABLE`) de aprovar ou editar quando a fila de envio está
 * fora (R-25): nada saiu e o rascunho volta a ficar em aberto. É o `erro_externo` da mensagem.
 */
export const RASCUNHO_FORA_DA_FILA = 'fila_indisponivel';

/** Ler o rascunho: a equipe do inbox. Agir (aprovar, editar, assumir): DONO e OPERADOR. */
export const PAPEIS_QUE_DECIDEM_RASCUNHO = Object.freeze([ROLES.DONO, ROLES.OPERADOR]);

/** Texto do WhatsApp (`LIMITES_DO_WHATSAPP.textoMax`). */
export const TEXTO_DO_RASCUNHO_MAXIMO = 4_096;
