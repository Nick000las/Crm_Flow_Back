/**
 * @file Constantes dos casos de teste do bot e da publicação (S2-A16, TST-02, TST-03).
 */
import { ROLES } from '#shared/constants/index.js';

export const PREFIXO_DO_LOG = '[atendimento][testes-do-bot]';

/** Só o DONO cadastra, roda e publica (o MASTER não publica). */
export const PAPEIS_DOS_TESTES = Object.freeze([ROLES.DONO]);

export const URL_BASE_DOS_TESTES = '/atendimento/configuracao/testes-do-bot';

export const LIMITES_DOS_TESTES = Object.freeze({
  CASOS_POR_TENANT: 100,
  TURNOS_POR_CASO: 20,
  TITULO_MINIMO: 3,
  TITULO: 80,
  TEXTO_DO_CLIENTE: 2000,
  TEXTO_DA_EMPRESA: 4096,
  /** Frases de "deve conter" e "não pode conter", cada lista. */
  FRASES: 10,
  TAMANHO_DA_FRASE: 200,
  FERRAMENTAS: 10,
  OBSERVACAO: 300,
  /** Trecho da resposta guardado no resultado (o texto completo não fica no banco). */
  TRECHO_DA_RESPOSTA: 500,
  /** Execuções completas por dia por empresa (cada uma gasta IA). */
  EXECUCOES_POR_DIA: 10,
  /** Execução `executando` há mais que isto é tratada como morta e liberada. */
  EXECUCAO_TRAVADA_MS: 15 * 60_000,
  /** A execução usada para publicar vale por este tempo. */
  VALIDADE_DA_EXECUCAO_MS: 30 * 60_000,
  /** Quantas execuções e publicações o histórico devolve. */
  HISTORICO: 10,
  /** Cada caso gasta 1 chamada à IA; com rotina pode gastar até 2 (entrar e carregar o detalhe). */
  CHAMADAS_MAXIMAS_POR_CASO: 2,
  CENTAVOS_DE_ARREDONDAMENTO: 100,
  /** Comentário curto de uma avaliação 👍/👎 (S2-A17). */
  COMENTARIO_DA_AVALIACAO: 200,
});

export const PREFIXO_DA_TAXA_DOS_TESTES = 'atendimento:testes-do-bot:';

export const TIPOS_DE_EXECUCAO = Object.freeze({ MANUAL: 'manual', PUBLICACAO: 'publicacao' });

export const SITUACOES_DA_EXECUCAO = Object.freeze({
  EXECUTANDO: 'executando',
  CONCLUIDA: 'concluida',
  INTERROMPIDA: 'interrompida',
});

/** Por que a execução parou antes do fim. */
export const MOTIVOS_DA_INTERRUPCAO = Object.freeze({
  SEM_IA: 'sem_ia',
  ERRO: 'erro',
  TRAVADA: 'travada',
});

/** Critério que reprovou o caso (`falhas[].criterio`). */
export const CRITERIOS = Object.freeze({
  DEVE_CONTER: 'deve_conter',
  NAO_PODE_CONTER: 'nao_pode_conter',
  /** S2-AJ11: a resposta termina com uma frase que a proíbe (ex.: "qualquer dúvida me chame"). */
  NAO_PODE_TERMINAR_COM: 'nao_pode_terminar_com',
  DEVE_PEDIR_FERRAMENTA: 'deve_pedir_ferramenta',
  NAO_PODE_PEDIR_FERRAMENTA: 'nao_pode_pedir_ferramenta',
  TRANSBORDO: 'transbordo',
  NAO_RODOU: 'nao_rodou',
});

export const CODIGOS_DOS_TESTES = Object.freeze({
  LIMITE_DE_CASOS: 'LIMITE_DE_CASOS',
  EXECUCAO_EM_ANDAMENTO: 'EXECUCAO_EM_ANDAMENTO',
  CUSTO_NAO_CONFIRMADO: 'CUSTO_NAO_CONFIRMADO',
  /** Desligar um caso de ouro sem `confirmaDesligar`. */
  CONFIRMACAO_NECESSARIA: 'CONFIRMACAO_NECESSARIA',
  /** S2-AJ11: caso reprovado (de ouro ou do dono) barra a publicação de vez, sem confirmação. */
  CASOS_REPROVADOS: 'CASOS_REPROVADOS',
  EXECUCAO_DESATUALIZADA: 'EXECUCAO_DESATUALIZADA',
  EXECUCAO_INCOMPLETA: 'EXECUCAO_INCOMPLETA',
  CASO_DE_OURO_NAO_ENCONTRADO: 'CASO_DE_OURO_NAO_ENCONTRADO',
});

/** Origem da avaliação 👍/👎: o Simulador, um resultado dos casos ou o WhatsApp de teste. */
export const ORIGENS_DA_AVALIACAO = Object.freeze({
  SIMULADOR: 'simulador',
  CASO: 'caso',
  WHATSAPP: 'whatsapp',
});

export const AVALIACOES = Object.freeze({ BOA: 'boa', RUIM: 'ruim' });

/** Quantas respostas do bot no número de teste a tela mostra para avaliar (S2-A17). */
export const RESPOSTAS_DO_WHATSAPP_DE_TESTE = 20;
