/**
 * @file Constantes do expurgo das conversas antigas (S3-F03, SEG-08): prazos, padrão, auditoria e
 * mensagens. Os limites espelham os CHECKs da migration 0216.
 */

/** Prazos em meses. O da mídia nunca passa do da conversa. */
export const PRAZOS_DO_EXPURGO = Object.freeze({ MINIMO: 1, MAXIMO: 600, PADRAO: 18 });

/** Execuções devolvidas na listagem, da mais nova para a mais antiga. */
export const LIMITE_DAS_EXECUCOES = 30;

/** Tamanho de `expurgo_execucoes.erro_codigo`. */
export const TAMANHO_DO_CODIGO_DE_ERRO = 80;

export const AUDITORIA_DO_EXPURGO = Object.freeze({
  ACAO: 'expurgo_configurado',
  ENTIDADE: 'atendimento',
});

export const MENSAGENS_DO_EXPURGO = Object.freeze({
  LIGADO_INVALIDO: 'Informe ligado: true ou false',
  PRAZO_INVALIDO: `O prazo deve ser de ${PRAZOS_DO_EXPURGO.MINIMO} a ${PRAZOS_DO_EXPURGO.MAXIMO} meses`,
  MIDIA_MAIOR_QUE_CONVERSA: 'O prazo da mídia não pode ser maior que o das conversas',
  SIMULE_ANTES: 'Simule a limpeza com estes mesmos prazos antes de ligar ou encurtar',
});
