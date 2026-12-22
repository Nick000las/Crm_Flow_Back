/**
 * @file Constantes da atribuição e da transferência de conversa (S1-E03, INB-08).
 */
import { ROLES } from '#shared/constants/index.js';

/** Tipos de evento no histórico da conversa (`conversa_eventos.tipo`). */
export const TIPOS_DE_EVENTO_DA_CONVERSA = Object.freeze({
  ATRIBUICAO: 'atribuicao',
  TRANSFERENCIA: 'transferencia',
  /** S3-C02: a atribuição feita pelo roteamento (sem autor; a nota diz carteira ou fila). */
  ROTEAMENTO: 'roteamento',
  /** S3-C05: voltou para a fila por falta de resposta no prazo (sem autor e sem novo dono). */
  REENCAMINHAMENTO: 'reencaminhamento',
});

/** Tamanho máximo da nota da transferência (caracteres). */
export const NOTA_DA_TRANSFERENCIA_MAXIMO = 500;

/** Quantos eventos o histórico devolve (os mais antigos primeiro). */
export const HISTORICO_LIMITE = 200;

/** Quem pode receber uma conversa: usuário ativo DONO ou OPERADOR (o MASTER só lê). */
export const PAPEIS_QUE_RECEBEM_CONVERSA = Object.freeze([ROLES.DONO, ROLES.OPERADOR]);

/** Quem pode atribuir e transferir: DONO (tudo) e OPERADOR (as suas e as sem dono). */
export const PAPEIS_QUE_ATRIBUEM = Object.freeze([ROLES.DONO, ROLES.OPERADOR]);
