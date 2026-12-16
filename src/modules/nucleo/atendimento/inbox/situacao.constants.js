/**
 * @file Constantes da situação da conversa (S2-G05, INB-15): resolver, marcar como pendente e
 * adiar até uma data. Espelham os CHECKs da migration 0198. `resolvida` não é daqui: é o
 * `status` da conversa (`STATUS_DA_CONVERSA.RESOLVIDA`).
 */

/** `conversas.situacao`: a marcação da equipe por cima de `aberta` e `pausada`. */
export const SITUACOES_DA_CONVERSA = Object.freeze({
  NENHUMA: 'nenhuma',
  PENDENTE: 'pendente',
  ADIADA: 'adiada',
});

/** Ações de `PATCH /atendimento/conversas/:conversaId/situacao`. */
export const ACOES_DA_SITUACAO = Object.freeze({
  RESOLVER: 'resolver',
  PENDENTE: 'pendente',
  ADIAR: 'adiar',
  RETOMAR: 'retomar',
});

/** Atalhos de adiamento: o servidor calcula a data no fuso do tenant. */
export const ATALHOS_DE_ADIAMENTO = Object.freeze({
  UMA_HORA: '1h',
  AMANHA: 'amanha',
  PROXIMA_SEMANA: 'proxima_semana',
});

/** Valores de `?situacao=` na lista (somam-se a `escopo`, `recorte` e `status`). */
export const SITUACOES_DO_FILTRO = Object.freeze({
  /** Aberta ou pausada, sem marcação. */
  ABERTA: 'aberta',
  PENDENTE: 'pendente',
  ADIADA: 'adiada',
  RESOLVIDA: 'resolvida',
});

/** Regras do adiamento e da varredura do worker. */
/** "Amanhã" e "próxima semana" voltam às 09:00 do fuso do tenant. */
const HORA_DO_RETORNO = 9;
/** Folga mínima a partir de agora (contra relógio atrasado do cliente). */
const ANTECEDENCIA_MINIMA_MS = 60_000;
const HORIZONTE_MAXIMO_DIAS = 365;
const INTERVALO_DA_VARREDURA_MS = 60_000;
const LOTE_DA_VARREDURA = 200;

export const ADIAMENTO = Object.freeze({
  HORA_DO_RETORNO,
  ANTECEDENCIA_MINIMA_MS,
  HORIZONTE_MAXIMO_DIAS,
  INTERVALO_DA_VARREDURA_MS,
  LOTE_DA_VARREDURA,
});

/** `notificacoes.tipo` do retorno da conversa adiada: o sino abre a conversa por `dados.conversaId`. */
export const TIPO_DE_NOTIFICACAO_DO_RETORNO = 'conversa_adiada_voltou';

/** Mensagens públicas (a tela mostra como vêm). */
export const MENSAGENS_DA_SITUACAO = Object.freeze({
  CONVERSA_NAO_ENCONTRADA: 'Conversa não encontrada',
  CONVERSA_RESOLVIDA: 'Conversa resolvida não aceita pendente nem adiamento',
  ATALHO_OU_DATA: 'Informe o atalho ou a data do adiamento',
  DATA_INVALIDA: 'Informe uma data válida com fuso, em ISO 8601',
  DATA_NO_PASSADO: 'Escolha um horário a partir de agora',
  DATA_DISTANTE: 'Adie por no máximo 1 ano',
  TITULO_DO_RETORNO: 'Conversa adiada voltou',
  CORPO_DO_RETORNO: 'Chegou a data combinada para esta conversa.',
});
