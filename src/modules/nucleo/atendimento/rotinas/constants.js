/**
 * @file Constantes das rotinas do bot (S2-A02, RESP-05): limites de tamanho e por tenant (espelham
 * os CHECKs da migration 0119), papéis, o que fazer ao terminar, as situações da auditoria de uso
 * (AJ07) e os códigos de conflito das rotas.
 */
import { ROLES } from '#shared/constants/index.js';

/** Limites das rotinas. Os de texto espelham os CHECKs de `rotinas` (0119). */
export const LIMITES_DAS_ROTINAS = Object.freeze({
  /** Rotinas por tenant (ativas e desativadas). */
  ROTINAS: 30,
  /** Rotinas ativas ao mesmo tempo: todas entram na lista curta de cada rodada (tokens). */
  ATIVAS: 10,
  TITULO: 80,
  TITULO_MINIMO: 3,
  QUANDO_USAR: 300,
  QUANDO_USAR_MINIMO: 10,
  PASSOS: 4_000,
  PASSOS_MINIMO: 20,
  QUANDO_TERMINA: 300,
  /** Ferramentas permitidas numa rotina. */
  FERRAMENTAS: 10,
  /** Versões listadas no histórico. */
  VERSOES_NA_LISTA: 50,
  /**
   * Rodadas seguidas na mesma rotina antes de encerrá-la (AJ07, decisão 5 dos ajustes: começar
   * conservador e calibrar no simulador). Passou disso, a rotina sai com `limite_de_turnos` e a
   * conversa volta ao fluxo normal.
   */
  TURNOS_SEM_SAIR: 12,
  /**
   * Chamadas à IA por rodada com rotina: a segunda só quando o modelo entra numa rotina que não
   * estava carregada (espelha o CHECK de `rotinas_uso.chamadas_ia`).
   */
  CHAMADAS_POR_RODADA: 2,
  /** Caracteres por token na estimativa da prévia (português, aproximado). */
  CARACTERES_POR_TOKEN: 4,
});

/** O que acontece quando a rotina termina (`rotinas.ao_terminar`). */
export const AO_TERMINAR = Object.freeze({
  /** Volta ao atendimento normal. É o padrão. */
  VOLTAR_AO_FLUXO: 'voltar_ao_fluxo',
  /** Passa a conversa para uma pessoa da equipe (transbordo). */
  TRANSBORDAR: 'transbordar',
});

/** Autonomia que a rotina pode dar a uma ferramenta: só restringe (C13). */
export const AUTONOMIAS_NA_ROTINA = Object.freeze({
  SOMBRA: 'sombra',
  AUTONOMO: 'autonomo',
});

/** `rotinas_versoes.acao`. */
export const ACOES_DA_VERSAO = Object.freeze({
  CRIADA: 'criada',
  EDITADA: 'editada',
  ATIVADA: 'ativada',
  DESATIVADA: 'desativada',
});

/** `rotinas_uso.situacao`: a rotina na rodada (entrada do S2-A03, saída do AJ07). */
export const SITUACOES_DA_ROTINA = Object.freeze({
  /** A rodada entrou na rotina (o modelo a escolheu pela lista curta). */
  ENTROU: 'entrou',
  /** Continua na rotina já em andamento. */
  SEGUINDO: 'seguindo',
  /** O passo a passo terminou. */
  CONCLUIDA: 'concluida',
  /** A conversa mudou de assunto: volta ao fluxo normal. */
  SAIU: 'saiu',
  /** A rodada transbordou com a rotina em andamento (ou a rotina terminou passando à equipe). */
  TRANSBORDOU: 'transbordou',
  /** Ficou mais rodadas do que o limite na mesma rotina. */
  LIMITE_DE_TURNOS: 'limite_de_turnos',
});

/** Situações em que a rotina continua valendo na próxima rodada. */
export const SITUACOES_EM_ANDAMENTO = Object.freeze([
  SITUACOES_DA_ROTINA.ENTROU,
  SITUACOES_DA_ROTINA.SEGUINDO,
]);

/** O que o modelo diz da rotina na decisão (`"rotina": { "codigo", "situacao" }`). */
export const SITUACOES_DO_MODELO = Object.freeze({
  SEGUINDO: 'seguindo',
  CONCLUIDA: 'concluida',
  SAIU: 'saiu',
});

/** Motivo da rodada quando a rotina termina passando a conversa à equipe. */
export const MOTIVO_ROTINA_CONCLUIDA = 'rotina_concluida';

/** Códigos de conflito (`error.details.codigo`, 409). */
export const CONFLITOS_DA_ROTINA = Object.freeze({
  TITULO_REPETIDO: 'titulo_repetido',
  LIMITE_DE_ROTINAS: 'limite_de_rotinas',
  LIMITE_DE_ATIVAS: 'limite_de_ativas',
  VERSAO_DESATUALIZADA: 'versao_desatualizada',
});

/** Só o DONO lê e edita as rotinas (sprint-2, seção 9, item 13). */
export const PAPEIS_DAS_ROTINAS = Object.freeze([ROLES.DONO]);

/** Prefixo dos logs: só ids e códigos. */
export const PREFIXO_DO_LOG = '[atendimento:rotinas]';
