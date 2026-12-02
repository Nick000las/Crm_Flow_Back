/**
 * @file Consumo de eventos com cursor por consumidor (C1, docs/bot/contratos.md).
 */
/** Consumo de eventos com cursor por consumidor (C1, docs/bot/contratos.md). */
export const CONSUMO_DE_EVENTOS = Object.freeze({
  /** Eventos por rodada de `processarConsumidor`, quando o consumidor não diz. */
  LOTE_PADRAO: 100,
  /** Sem confirmação nesse prazo, outra instância pode pegar o tenant. */
  RESERVA_SEGUNDOS: 30,
  /** Na 5ª falha seguida, o evento vai para a lista de falhos e o cursor segue. */
  MAX_TENTATIVAS: 5,
  /** Espera depois da n-ésima falha: base × fator^(n-1), até o teto. */
  ESPERA_BASE_SEGUNDOS: 30,
  ESPERA_FATOR: 2,
  ESPERA_TETO_SEGUNDOS: 900,
  /** No máximo um aviso de evento falho por (consumidor, tenant) nesse intervalo. */
  AVISO_INTERVALO_HORAS: 24,
  /** Limpeza: apaga o que todo consumidor que retém eventos já passou e tem mais que isso. */
  LIMPEZA_DIAS: 7,
  /** `erro_codigo` é `varchar(100)`. */
  MAX_CODIGO_ERRO: 100,
});

/** Para a idade da limpeza, em dias. */
export const MS_POR_DIA = 86_400_000;

/** Curinga no fim do tipo: `deal.*` casa `deal.updated`; `*` casa tudo. */
export const CURINGA_DE_TIPO = '*';

/**
 * `seq` zerado: com ele, a posição `(txid, seq)` quer dizer "tudo antes deste
 * txid já foi visto", porque a identity do `seq` começa em 1 (migration 0051).
 */
export const SEQ_ZERADO = '0';

/** Código do erro quando ele não traz `code` nem `name`. */
export const CODIGO_ERRO_DESCONHECIDO = 'ERRO_DESCONHECIDO';

/** Aviso aos DONOs quando um evento vai para a lista de falhos (decisão do dono, 24/11/2026). */
export const AVISO_DE_EVENTO_FALHO = Object.freeze({
  MODULO: 'core',
  TIPO: 'evento_falho',
  TITULO: 'Falha em uma automação',
  CORPO:
    'Um processamento automático não conseguiu concluir. Nossa equipe já foi avisada pelos registros do sistema.',
});
