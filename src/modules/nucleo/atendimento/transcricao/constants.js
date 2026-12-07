/**
 * @file Constantes da transcrição de áudio das mensagens recebidas (S1-C05, ENT-02, INB-22).
 */

/** Fila da transcrição: um job por mensagem de áudio recebida. */
export const FILA_DE_TRANSCRICAO = Object.freeze({
  NOME: 'atendimento-transcricao',
  JOB: 'transcrever-audio',
  TENTATIVAS: 3,
  ESPERA_INICIAL_MS: 10_000,
  MANTER_CONCLUIDOS: 1_000,
  MANTER_FALHOS: 5_000,
  CONCORRENCIA: 2,
});

const SEGUNDOS_DO_LIMITE = 5 * 60;
/** ~80 kbps: acima do áudio de voz do WhatsApp (Opus, ~16-32 kbps) com folga, abaixo de música em alta qualidade. */
const BYTES_POR_SEGUNDO_MAXIMO = 10_000;

/**
 * Limite por áudio. DECISÃO EM ABERTO do C6 v2 ("valor é do dono"): padrão
 * conservador de 5 minutos. O provedor só informa a duração depois de
 * transcrever (e cobrar), então o teto é aplicado antes pelo tamanho do
 * arquivo, que limita a duração para áudio de voz (`SEGUNDOS` x
 * `BYTES_POR_SEGUNDO_MAXIMO`). Acima: não transcreve e marca o motivo.
 */
export const LIMITE_DO_AUDIO = Object.freeze({
  SEGUNDOS: SEGUNDOS_DO_LIMITE,
  BYTES: SEGUNDOS_DO_LIMITE * BYTES_POR_SEGUNDO_MAXIMO,
});

/** `mensagens.erro_codigo` de uma mensagem de áudio recebida cuja transcrição não vai acontecer. */
export const MOTIVOS_DA_TRANSCRICAO = Object.freeze({
  ACIMA_DO_LIMITE: 'transcricao_acima_do_limite',
  FALHOU: 'transcricao_falhou',
});
