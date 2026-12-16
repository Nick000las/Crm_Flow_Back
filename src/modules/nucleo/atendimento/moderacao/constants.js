/**
 * @file Constantes da moderação da conversa (S2-G08, INB-09 e INB-10): bloqueio do contato e marca
 * de conteúdo ofensivo. Nada aqui apaga mensagem nem histórico.
 */

/** `contatos_bloqueio_auditoria.acao` (espelha o CHECK da migration 0200). */
export const ACOES_DO_BLOQUEIO = Object.freeze({
  BLOQUEIO: 'bloqueio',
  DESBLOQUEIO: 'desbloqueio',
});

/** Tipo da notificação (sino) para o atendente responsável pela conversa. */
export const TIPO_DE_NOTIFICACAO_OFENSIVA = 'mensagem_ofensiva';

/** Quantos eventos de auditoria a tela lê de uma vez. */
export const LIMITE_DA_AUDITORIA = 50;

/** Mensagens públicas (a tela mostra como vêm). */
export const MENSAGENS_DA_MODERACAO = Object.freeze({
  CONVERSA_NAO_ENCONTRADA: 'Conversa não encontrada',
  MENSAGEM_NAO_ENCONTRADA: 'Mensagem não encontrada',
  SO_MENSAGEM_RECEBIDA: 'Só a mensagem recebida do cliente pode ser marcada como ofensiva',
  ENVIO_BLOQUEADO: 'O contato está bloqueado: o bot e as automações não enviam mensagens para ele',
  TITULO_OFENSIVA: 'Mensagem marcada como ofensiva',
});
