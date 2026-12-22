/**
 * @file Constantes do prazo de primeira resposta (S3-C04, EQP-05) e do reencaminhamento sem
 * resposta (S3-C05, TRA-11; migration 0211).
 */

export const LIMITES_DO_SLA = Object.freeze({
  PRAZO_MINIMO: 5,
  PRAZO_MAXIMO: 10_080,
  REENCAMINHAMENTOS_MINIMO: 1,
  REENCAMINHAMENTOS_MAXIMO: 5,
});

/** "Perto do prazo": a partir desta fração dele, em minutos de atendimento. */
export const FRACAO_DE_PERTO = 0.8;

export const CONFIG_PADRAO_DO_SLA = Object.freeze({
  prazoMinutos: null,
  reencaminhar: false,
  maxReencaminhamentos: 1,
  ativoDesde: null,
  reencaminharDesde: null,
});

export const VARREDURA_DO_SLA = Object.freeze({
  INTERVALO_MS: 60_000,
  /** Espera parada há mais que isto não é mais avisada nem reencaminhada. */
  JANELA_DIAS: 30,
  /** Conversas esperando lidas por tenant a cada rodada (as mais recentes primeiro). */
  LOTE: 2_000,
});

export const NOTA_DO_REENCAMINHAMENTO = 'Sem resposta no prazo: voltou para a fila';

/** Sino. */
export const NOTIFICACOES_DO_SLA = Object.freeze({
  PERTO: {
    TIPO: 'sla_perto',
    TITULO: 'Conversa perto do prazo de resposta',
    CORPO: 'Um cliente ainda espera a primeira resposta.',
  },
  ESTOURADO: {
    TIPO: 'sla_estourado',
    TITULO: 'Prazo de resposta estourado',
    CORPO: 'Um cliente está sem a primeira resposta além do prazo.',
  },
  REENCAMINHADA: {
    TIPO: 'conversa_reencaminhada',
    TITULO: 'Conversa reencaminhada',
    CORPO: 'Uma conversa sua ficou sem resposta no prazo e voltou para a fila.',
  },
});

export const MENSAGENS_DO_SLA = Object.freeze({
  PRAZO_INVALIDO: `Informe um prazo de ${LIMITES_DO_SLA.PRAZO_MINIMO} a ${LIMITES_DO_SLA.PRAZO_MAXIMO} minutos, ou deixe desligado`,
  MAXIMO_INVALIDO: `O máximo de reencaminhamentos vai de ${LIMITES_DO_SLA.REENCAMINHAMENTOS_MINIMO} a ${LIMITES_DO_SLA.REENCAMINHAMENTOS_MAXIMO}`,
  SEM_PRAZO: 'Para reencaminhar, defina o prazo de primeira resposta',
  SEM_ROTEAMENTO: 'Para reencaminhar, ligue o roteamento em Equipes e filas',
});
