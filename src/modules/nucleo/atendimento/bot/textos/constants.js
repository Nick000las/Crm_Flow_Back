/**
 * @file Constantes dos textos automáticos na rodada do bot (S1-C09 e S1-D06) e do encerramento
 * por inatividade.
 */

/** `avisos_automaticos.tipo` (0085). */
export const TIPOS_DE_AVISO_AUTOMATICO = Object.freeze({
  BOAS_VINDAS: 'boas_vindas',
  FORA_DO_HORARIO: 'fora_do_horario',
  INATIVIDADE: 'inatividade',
});

/** Chave das boas-vindas: uma por conversa. */
export const CHAVE_DAS_BOAS_VINDAS = 'conversa';

/** Chave do fora do horário quando não há próxima abertura no ano. */
export const CHAVE_SEM_ABERTURA = 'sem_abertura';

/** O mesmo contato não é recebido de novo em outra conversa dentro deste prazo. */
export const PERIODO_DAS_BOAS_VINDAS_SEGUNDOS = 86_400;

/** Base da mensagem de transbordo fora do horário (S1-D06) sem texto do dono. */
export const AVISO_DE_TRANSBORDO_FORA_DO_HORARIO =
  'Recebemos a sua mensagem e já avisamos a nossa equipe.';

/** Promessa quando o horário não tem próxima abertura calculável. */
export const PROMESSA_SEM_DATA = 'Nossa equipe responde assim que voltar a atender.';

/** `Date#getUTCDay` → como se diz o dia. */
export const DIAS_PARA_O_CLIENTE = Object.freeze([
  'no domingo',
  'na segunda-feira',
  'na terça-feira',
  'na quarta-feira',
  'na quinta-feira',
  'na sexta-feira',
  'no sábado',
]);

/**
 * Transbordo do anti-loop (S1-C11): nada é enviado, para não alimentar o laço com outro robô.
 */
export const MOTIVOS_SEM_MENSAGEM = Object.freeze(['limite_de_respostas', 'eco', 'repeticao']);

/** Boas-vindas que já se apresentam como assistente virtual dispensam o aviso do RESP-03. */
export const APRESENTA_ASSISTENTE = /\b(assistente|atendente)\s+(virtual|digital)\b/iu;

export const INATIVIDADE = Object.freeze({
  /** Intervalo entre as rodadas do job no worker. */
  INTERVALO_MS: 300_000,
  /** Conversas por tenant em cada rodada; o resto fica para a próxima. */
  LOTE: 100,
});
