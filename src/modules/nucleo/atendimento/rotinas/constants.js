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
  /**
   * Rotinas na lista curta de uma rodada (S2-A03, tokens). Com mais ativas do que isso, entram as
   * de uso mais recente no tenant (depois pelo título), sempre com a rotina em andamento.
   */
  LISTA_CURTA: 10,
  /** Indicações de rotina lidas do JSON do modelo numa rodada (o resto é ignorado). */
  INDICACOES_LIDAS: 5,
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
   * Rodadas seguidas SEM PROGRESSO na mesma rotina antes de encerrá-la (AJ07, decisão 5 dos
   * ajustes: começar conservador e calibrar no simulador). Progresso é determinístico
   * (`progressoDaRodada`): o modelo disse `seguindo` (avançou o passo a passo) ou a rodada trouxe
   * dado novo da extração. Chegou a este número, a próxima rodada encerra a rotina antes da
   * consulta (`limite_de_turnos`, motivo `limite_de_turnos_sem_progresso`). Calibração em
   * `rotinas/saida.test.js` e no contrato (C13, Rotinas).
   */
  TURNOS_SEM_PROGRESSO: 4,
  /**
   * Teto de segurança de rodadas seguidas na mesma rotina, com ou sem progresso (modelo que diz
   * `seguindo` para sempre): encerra com `limite_de_turnos` (motivo `limite_de_turnos`).
   */
  TETO_DE_TURNOS: 30,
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
  /** O rascunho virou a versão em vigor (S3-E04, migration 0215). */
  PUBLICADA: 'publicada',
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
  /** Passou do limite de rodadas sem progresso (ou do teto) na mesma rotina. */
  LIMITE_DE_TURNOS: 'limite_de_turnos',
});

/** Situações em que a rotina continua valendo na próxima rodada. */
export const SITUACOES_EM_ANDAMENTO = Object.freeze([
  SITUACOES_DA_ROTINA.ENTROU,
  SITUACOES_DA_ROTINA.SEGUINDO,
]);

/**
 * O que o modelo diz da rotina na decisão (`"rotina": { "codigo", "situacao" }`). Situação
 * ausente ou desconhecida vale `fora_do_roteiro` (AJ07: continua, conservadoramente, sem contar
 * como progresso).
 */
export const SITUACOES_DO_MODELO = Object.freeze({
  /** Avançou o passo a passo nesta resposta (conta como progresso). */
  SEGUINDO: 'seguindo',
  /** Respondeu a algo fora do roteiro sem avançar: a rotina continua e retoma depois. */
  FORA_DO_ROTEIRO: 'fora_do_roteiro',
  CONCLUIDA: 'concluida',
  SAIU: 'saiu',
});

/**
 * Por que a rotina saiu (AJ07, `rodadas_bot.fontes.rotina.motivoDaSaida`). Em `rotinas_uso`, a
 * situação continua uma das de `SITUACOES_DA_ROTINA`.
 */
export const SAIDAS_DA_ROTINA = Object.freeze({
  CONCLUIDA: 'concluida',
  /** O modelo disse `saiu`: o cliente mudou de assunto de vez. */
  MUDOU_DE_ASSUNTO: 'mudou_de_assunto',
  /** O modelo indicou outra rotina (a outra só entra na rodada seguinte). */
  TROCA: 'troca_de_rotina',
  /** A rodada transbordou com a rotina em andamento. */
  TRANSBORDO: 'transbordo',
  LIMITE_SEM_PROGRESSO: 'limite_de_turnos_sem_progresso',
  TETO_DE_TURNOS: 'limite_de_turnos',
  DESATIVADA: 'rotina_desativada',
  APAGADA: 'rotina_apagada',
});

/**
 * Por que a rodada ficou com a rotina que ficou (S2-A03, `rodadas_bot.fontes.selecaoDeRotina`).
 * Só o JSON do modelo indica rotina; o código valida e decide.
 */
export const MOTIVOS_DA_SELECAO = Object.freeze({
  /** Nenhuma rotina indicada nem em andamento. */
  NENHUMA: 'nenhuma',
  /** O modelo indicou uma rotina válida da lista curta. */
  INDICADA: 'indicada',
  /** O modelo indicou mais de uma válida: ficou a em andamento, senão a de menor código. */
  DESEMPATE: 'desempate',
  /** Só indicações descartadas (código fora da lista curta ou rotina encerrada na rodada). */
  DESCARTADA: 'descartada',
  /**
   * Com rotina em andamento, o modelo não indicou nenhuma válida (esqueceu a chave ou mandou
   * código inválido): a rotina continua, conservadoramente, sem contar progresso (AJ07).
   */
  SEM_INDICACAO: 'sem_indicacao',
  /**
   * Com rotina em andamento, o modelo indicou outra: a em andamento sai nesta rodada e a outra
   * só pode entrar na próxima (nunca duas rotinas na mesma rodada).
   */
  TROCA: 'troca_de_rotina',
});

/** Por que uma indicação do modelo foi descartada (S2-A03). */
export const DESCARTES_DA_SELECAO = Object.freeze({
  /**
   * O código não está na lista curta desta rodada: inexistente, rotina desativada, apagada, de
   * outro tenant ou fora do limite da lista.
   */
  CODIGO_INVALIDO: 'codigo_invalido',
  /** A rotina acabou de ser encerrada pelo limite de rodadas: não volta na mesma rodada. */
  ENCERRADA_NA_RODADA: 'encerrada_na_rodada',
  /** Perdeu no desempate (o modelo indicou mais de uma). */
  DESEMPATE: 'desempate',
  /** Pedia trocar a rotina em andamento: fica para a próxima rodada. */
  TROCA_ADIADA: 'troca_adiada',
});

/** Por que a rotina em andamento terminou antes da consulta à IA (S2-A03, AJ07). */
export const ENCERRAMENTOS_DA_ROTINA = Object.freeze({
  /** Rodadas seguidas sem progresso chegaram a `TURNOS_SEM_PROGRESSO`. */
  LIMITE_SEM_PROGRESSO: 'limite_de_turnos_sem_progresso',
  /** Teto de segurança (`TETO_DE_TURNOS`), mesmo com progresso. */
  LIMITE_DE_TURNOS: 'limite_de_turnos',
  /** Desativada no meio da conversa. */
  DESATIVADA: 'rotina_desativada',
  /** Apagada no meio da conversa. */
  APAGADA: 'rotina_apagada',
});

/** Motivo da rodada quando a rotina termina passando a conversa à equipe. */
export const MOTIVO_ROTINA_CONCLUIDA = 'rotina_concluida';

/** Códigos de conflito (`error.details.codigo`, 409). */
export const CONFLITOS_DA_ROTINA = Object.freeze({
  TITULO_REPETIDO: 'titulo_repetido',
  LIMITE_DE_ROTINAS: 'limite_de_rotinas',
  LIMITE_DE_ATIVAS: 'limite_de_ativas',
  /** O rascunho foi salvo ou descartado em outro lugar (S3-E04). */
  RASCUNHO_DESATUALIZADO: 'RASCUNHO_DESATUALIZADO',
  /** Falta preencher algo do fluxo para publicar (S3-E04). */
  FLUXO_INCOMPLETO: 'FLUXO_INCOMPLETO',
  VERSAO_DESATUALIZADA: 'versao_desatualizada',
});

/** Só o DONO lê e edita as rotinas (sprint-2, seção 9, item 13). */
export const PAPEIS_DAS_ROTINAS = Object.freeze([ROLES.DONO]);

/** Prefixo dos logs: só ids e códigos. */
export const PREFIXO_DO_LOG = '[atendimento:rotinas]';
