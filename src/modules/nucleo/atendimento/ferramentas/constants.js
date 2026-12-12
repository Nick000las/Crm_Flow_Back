/**
 * @file Constantes do motor de ferramentas do bot (S2-A01, C13): níveis de autonomia, passos da
 * auditoria, códigos de recusa e falha e os limites de tamanho e tempo. Espelham os CHECKs da
 * migration 0113.
 */
import { ROLES } from '#shared/constants/index.js';

/**
 * Autonomia de uma ferramenta (`ferramentas_config.autonomia`). Na tela: "Nunca faz",
 * "Pede minha aprovação" e "Faz sozinho" (sprint-2, seção 8).
 */
export const AUTONOMIAS = Object.freeze({
  /** Não liberada: o modelo nem a vê; pedido recusado. É o padrão (sem linha). */
  DESLIGADO: 'desligado',
  /** Vira sugestão: só executa quando uma pessoa aprova. */
  SOMBRA: 'sombra',
  /** Executa sozinha, e só em conversa no `autopilot`. */
  AUTONOMO: 'autonomo',
});

/** Ordem das autonomias, da mais restrita para a mais livre. */
export const ORDEM_DAS_AUTONOMIAS = Object.freeze([
  AUTONOMIAS.DESLIGADO,
  AUTONOMIAS.SOMBRA,
  AUTONOMIAS.AUTONOMO,
]);

/** `ferramentas_auditoria.tipo`: um passo da chamada. A situação é o último passo. */
export const PASSOS_DA_CHAMADA = Object.freeze({
  SUGERIDA: 'sugerida',
  RECUSADA: 'recusada',
  APROVADA: 'aprovada',
  REJEITADA: 'rejeitada',
  EXECUTADA: 'executada',
  FALHOU: 'falhou',
});

/**
 * Códigos de recusa e falha (`ferramentas_auditoria.codigo` e `ErroDeFerramenta.codigo`).
 * Lista fechada: é o contrato de erro do C13.
 */
export const CODIGOS_DA_FERRAMENTA = Object.freeze({
  /** Nome que não está no catálogo. */
  DESCONHECIDA: 'ferramenta_desconhecida',
  /** Entrada fora do schema (ou com chave a mais). */
  ENTRADA_INVALIDA: 'entrada_invalida',
  /** Entrada acima do limite de bytes. */
  ENTRADA_GRANDE_DEMAIS: 'entrada_grande_demais',
  /** O módulo da ferramenta não está contratado. */
  MODULO_NAO_CONTRATADO: 'modulo_nao_contratado',
  /** A flag de que a ferramenta depende está desligada. */
  FEATURE_DESLIGADA: 'feature_desligada',
  /** O tenant não liberou a ferramenta (autonomia `desligado`). */
  NAO_LIBERADA: 'ferramenta_nao_liberada',
  /** O BOT não tem a ação do C2 que a ferramenta exige. */
  SEM_PERMISSAO: 'sem_permissao',
  /** O tenant não tem o usuário técnico do BOT (C2). */
  SEM_ATOR: 'ator_indisponivel',
  /** Mais pedidos do que cabem numa rodada (SEG-15). */
  LIMITE_DA_RODADA: 'limite_da_rodada',
  /** A execução passou do tempo da ferramenta. O efeito pode ter acontecido. */
  TEMPO_ESGOTADO: 'tempo_esgotado',
  /** A ferramenta lançou erro. */
  FALHA_NA_EXECUCAO: 'falha_na_execucao',
  /** A ferramenta devolveu algo fora do schema de saída (ou grande demais). */
  SAIDA_INVALIDA: 'saida_invalida',
  /** Aprovar ou rejeitar o que já foi decidido. */
  JA_DECIDIDA: 'ja_decidida',
  /** A rotina em andamento não permite esta ferramenta (S2-A02). */
  FORA_DA_ROTINA: 'fora_da_rotina',
});

/** Limites do motor. */
export const LIMITES_DAS_FERRAMENTAS = Object.freeze({
  /** Pedidos de ferramenta por rodada (anti-loop, SEG-15). */
  POR_RODADA: 3,
  /** Bytes da entrada (JSON) aceitos do modelo. */
  ENTRADA_BYTES: 8_192,
  /** Bytes da saída (JSON) guardados na auditoria. */
  SAIDA_BYTES: 16_384,
  /** Caracteres de um texto guardado na auditoria (o resto é cortado). */
  TEXTO_NA_AUDITORIA: 500,
  /** Níveis de objeto ou lista guardados na auditoria. */
  PROFUNDIDADE_NA_AUDITORIA: 4,
  /** Chaves ou itens por nível guardados na auditoria. */
  ITENS_NA_AUDITORIA: 30,
  /** Tempo de execução padrão e máximo de uma ferramenta. */
  TIMEOUT_PADRAO_MS: 10_000,
  TIMEOUT_MAXIMO_MS: 30_000,
  /** Nome: minúsculas, dígitos e `_`, até 60. */
  NOME_MAXIMO: 60,
  /** Descrição que vai ao modelo. */
  DESCRICAO_MAXIMA: 500,
  /** Chamadas listadas por conversa. */
  LISTA_POR_CONVERSA: 50,
  /** Chave de idempotência. */
  CHAVE_MAXIMA: 200,
});

/** Formato do nome da ferramenta (igual ao CHECK de `ferramentas_config`). */
export const NOME_DA_FERRAMENTA = /^[a-z][a-z0-9_]{1,59}$/;

/** Quem executa: a ferramenta roda sempre como o BOT do tenant (C2), mesmo aprovada por pessoa. */
export const PAPEIS_QUE_EXECUTAM = Object.freeze([ROLES.BOT]);

/** Quem configura a autonomia: o dono (sprint-2, seção 9, item 13). O MASTER só lê. */
export const PAPEIS_QUE_CONFIGURAM = Object.freeze([ROLES.DONO]);
export const PAPEIS_QUE_LEEM_A_CONFIGURACAO = Object.freeze([ROLES.DONO, ROLES.MASTER]);

/** Quem aprova e rejeita a sugestão: como o rascunho do modo sombra (S1-D01). */
export const PAPEIS_QUE_DECIDEM = Object.freeze([ROLES.DONO, ROLES.OPERADOR]);

/** Prefixo dos logs: só ids e códigos. */
export const PREFIXO_DO_LOG = '[atendimento:ferramentas]';

/** S2-A04 a S2-A06: tamanho dos textos que o modelo manda às ferramentas que agem no CRM. */
export const LIMITES_DO_PEDIDO = Object.freeze({
  ETAPA: 120,
  FUNIL: 120,
  MOTIVO_PERDA: 500,
  TITULO_DA_TAREFA: 200,
  NOTAS_DA_TAREFA: 1000,
  TITULO_DO_CARD: 200,
});

export const TEMPO_DAS_FERRAMENTAS_DO_CRM = Object.freeze({
  PADRAO_MS: 10_000,
  MOVER_MS: 15_000,
  /** O card de serviço espera a trava por (pessoa, funil): até ~25 s. */
  CARD_MS: 25_000,
});
