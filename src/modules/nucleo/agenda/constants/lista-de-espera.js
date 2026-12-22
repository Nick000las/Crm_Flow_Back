/**
 * @file Constantes da lista de espera da agenda (S3-B02, AG-05; migration 0209): estados, partes do
 * dia, origens, motivos de recusa e limites. Espelham os CHECKs de `modulo_agenda.lista_de_espera`.
 */

/** `lista_de_espera.estado`. Só `aguardando` é ativa; as outras são finais. */
export const ESTADOS_DA_ESPERA = Object.freeze({
  AGUARDANDO: 'aguardando',
  ATENDIDA: 'atendida',
  REMOVIDA: 'removida',
  EXPIRADA: 'expirada',
});

/** `lista_de_espera.periodo`: a parte do dia que a pessoa aceita, no relógio do negócio. */
export const PERIODOS_DA_ESPERA = Object.freeze({
  MANHA: 'manha',
  TARDE: 'tarde',
  NOITE: 'noite',
  QUALQUER: 'qualquer',
});

/** Hora local (0 a 23) em que a tarde e a noite começam. Antes do meio-dia é manhã. */
export const INICIO_DOS_PERIODOS = Object.freeze({ TARDE: 12, NOITE: 18 });

/** `lista_de_espera.origem`. */
export const ORIGENS_DA_ESPERA = Object.freeze({ BOT: 'bot', EQUIPE: 'equipe', LINK: 'link' });

/** `details.motivo` do 409 ao entrar na lista. */
export const MOTIVOS_DA_ESPERA = Object.freeze({
  /** A pessoa já tem o máximo de entradas ativas. */
  LIMITE_DA_PESSOA: 'limite_da_pessoa',
  /** O período pedido já passou inteiro. */
  PERIODO_PASSADO: 'periodo_passado',
});

export const LIMITES_DA_ESPERA = Object.freeze({
  /** Entradas ativas por pessoa. */
  ATIVAS_POR_PESSOA: 5,
  /** Dias entre o primeiro e o último dia aceitos. */
  DIAS_DO_PERIODO: 62,
  /** Validade padrão e teto da entrada, em dias (o dono escolhe no atendimento). */
  VALIDADE_PADRAO_DIAS: 30,
  VALIDADE_MAXIMA_DIAS: 90,
  /** Interessados lidos por vaga (a rodada avisa só um lote). */
  INTERESSADOS_POR_VAGA: 50,
  /** Passo da conferência de que a vaga ainda está livre. */
  PASSO_DA_CONFERENCIA_MINUTOS: 5,
  /** Tela da equipe. */
  POR_PAGINA_PADRAO: 50,
  POR_PAGINA_MAXIMO: 100,
  CHAVE_MAXIMA: 200,
});
