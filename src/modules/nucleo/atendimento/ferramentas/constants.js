/**
 * @file Constantes do motor de ferramentas do bot (S2-A01, C13): níveis de autonomia, passos da
 * auditoria, códigos de recusa e falha e os limites de tamanho e tempo. Espelham os CHECKs da
 * migration 0113.
 */
import { ROLES } from '#shared/constants/index.js';

/**
 * Autonomia de uma ferramenta (`ferramentas_config.autonomia`). Na tela: "Nunca faz",
 * "Bloqueado", "Pede minha aprovação" e "Faz sozinho" (sprint-2, seção 8; S3-A07, SOM-04).
 */
export const AUTONOMIAS = Object.freeze({
  /** Não liberada: o modelo nem a vê; pedido recusado. É o padrão (sem linha). */
  DESLIGADO: 'desligado',
  /**
   * S3-A07 (SOM-04): o modelo vê a ação, mas quando ela é pedida o bot NÃO executa e passa a
   * conversa para a equipe (transbordo com o motivo `acao_bloqueada`, auditado). Diferente de
   * `desligado`, em que o bot só não usa a ação e segue conversando.
   */
  BLOQUEADO: 'bloqueado',
  /** Vira sugestão: só executa quando uma pessoa aprova. */
  SOMBRA: 'sombra',
  /** Executa sozinha, e só em conversa no `autopilot`. */
  AUTONOMO: 'autonomo',
});

/** Ordem das autonomias, da mais restrita para a mais livre. */
export const ORDEM_DAS_AUTONOMIAS = Object.freeze([
  AUTONOMIAS.DESLIGADO,
  AUTONOMIAS.BLOQUEADO,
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
  /** Modo observação (S2-A08, SOM-09): o que o bot faria. Desfecho: nada executa nem é aprovado. */
  OBSERVADA: 'observada',
});

/**
 * S2-A15: por que a pessoa rejeitou a sugestão (`ferramentas_auditoria.motivo`, lista fechada, o
 * mesmo CHECK da migration 0138). O texto livre (`motivo_texto`) é dado, nunca instrução.
 */
export const MOTIVOS_DA_REJEICAO = Object.freeze({
  RESPOSTA_ERRADA: 'resposta_errada',
  DADOS_INCORRETOS: 'dados_incorretos',
  NAO_ERA_PARA_FAZER: 'nao_era_para_fazer',
  CLIENTE_NAO_PEDIU: 'cliente_nao_pediu',
  TOM_INADEQUADO: 'tom_inadequado',
  OUTRO: 'outro',
});

/** Rejeições antigas (antes da 0138) e sem motivo escolhido contam sob este nome nas métricas. */
export const SEM_MOTIVO = 'sem_motivo';

/** S2-A15: tamanho do texto livre do motivo e janela da taxa de aprovação (dias). */
export const LIMITES_DA_REJEICAO = Object.freeze({ TEXTO: 200 });
export const JANELA_DA_TAXA_DIAS = Object.freeze({ PADRAO: 30, MAXIMA: 90 });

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
  /** S3-A07: a ação (ou o assunto do pedido, ex.: desconto) está em "Bloqueado": transborda. */
  ACAO_BLOQUEADA: 'acao_bloqueada',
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
  /** Valor em dinheiro inválido: negativo, zero indevido, moeda errada, fração de centavo (S2-A10). */
  VALOR_INVALIDO: 'valor_invalido',
  /** Desconto acima do teto do tenant (ou do produto), VEN-08. */
  DESCONTO_ACIMA_DO_TETO: 'desconto_acima_do_teto',
  /** Ferramenta que dá desconto sem teto definido pelo dono: nunca roda (VEN-08). */
  SEM_TETO_DE_DESCONTO: 'sem_teto_de_desconto',
  /** Janela de 24 h fechada: só template sai (S2-D01, enviar_arquivo). */
  FORA_DA_JANELA: 'fora_da_janela',
  /** S3-F05: primeiro pedido para cancelar a reserva; o bot oferece remarcar antes. */
  RETENCAO_OFERECIDA: 'retencao_oferecida',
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

/**
 * Laço de leitura (S2-B05, extensão do C13): o resultado de uma ferramenta de leitura liberada em
 * "Faz sozinho" volta ao modelo na mesma rodada. No máximo UMA ida e volta a mais por rodada, com
 * até `LEITURAS_POR_RODADA` leituras, cada resultado cortado em `CARACTERES_POR_RESULTADO`
 * (a consulta da agenda cabe com folga: 6 horários dão ~900 caracteres).
 */
export const LIMITES_DO_LACO_DE_LEITURA = Object.freeze({
  CHAMADAS_EXTRAS: 1,
  LEITURAS_POR_RODADA: 2,
  CARACTERES_POR_RESULTADO: 2_000,
  /** O pedido do modelo (a primeira resposta) que volta junto, para ele ver o que pediu. */
  CARACTERES_DO_PEDIDO: 1_000,
});

/**
 * Validação de valores em dinheiro (S2-A10): a moeda aceita, o maior valor que uma ferramenta
 * pode mover e as casas do percentual. Travas de segurança, não configuração do dono.
 */
export const LIMITES_DOS_VALORES = Object.freeze({
  MOEDA: 'BRL',
  /** R$ 10 milhões, em centavos: acima disso é valor absurdo, não preço. */
  MAXIMO_CENTAVOS: 1_000_000_000,
  /** Percentual de 0 a 100, com até 2 casas (10,25 %); contado em centésimos de ponto (1025). */
  PERCENTUAL_MAXIMO: 100,
  CENTESIMOS_POR_PONTO: 100,
  /** Reais com até 2 casas. */
  CENTAVOS_POR_REAL: 100,
  CASAS_DOS_CENTAVOS: 2,
  /** Folga de ponto flutuante ao ler um percentual (10,1 * 100 = 1009,9999...). */
  FOLGA_DO_PERCENTUAL: 1e-6,
  /** Diferença tolerada entre o preço final dado e o calculado pelo percentual. */
  TOLERANCIA_CENTAVOS: 1,
  /** Produtos com teto próprio. */
  PRODUTOS_COM_TETO: 200,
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
