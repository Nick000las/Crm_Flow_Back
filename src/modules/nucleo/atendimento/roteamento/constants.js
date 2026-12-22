/**
 * @file Constantes das filas, da presença do atendente, do limite de conversas simultâneas e do
 * roteamento por carteira (S3-C01 a S3-C03, TRA-08, EQP-04; migration 0210).
 */
import { ROLES } from '#shared/constants/index.js';

/** Quem pode receber conversa pelo roteamento (como na atribuição manual). */
export const PAPEIS_QUE_RECEBEM_PELO_ROTEAMENTO = Object.freeze([ROLES.DONO, ROLES.OPERADOR]);

/** Quem marca a própria presença (disponível ou ausente). O MASTER só lê. */
export const PAPEIS_COM_PRESENCA = Object.freeze([ROLES.DONO, ROLES.OPERADOR]);

/** Limites do cadastro. */
export const LIMITES_DO_ROTEAMENTO = Object.freeze({
  NOME_DA_FILA: 60,
  FILAS_POR_TENANT: 30,
  MEMBROS_POR_FILA: 200,
  LIMITE_MINIMO: 1,
  LIMITE_MAXIMO: 200,
});

/** Nome da fila padrão criada ao ligar o roteamento pela primeira vez. */
export const NOME_DA_FILA_PADRAO = 'Atendimento';

/**
 * Por que a conversa foi para quem foi (`resultado.motivo` do roteamento). Ids estáveis: a tela
 * e o histórico traduzem.
 */
export const MOTIVOS_DO_ROTEAMENTO = Object.freeze({
  /** O responsável do cliente no CRM estava disponível e com vaga. */
  CARTEIRA: 'carteira',
  /** Distribuído entre os disponíveis da fila (o de menos conversas abertas). */
  FILA: 'fila',
  /** Ninguém disponível (ausentes, fora do horário ou todos no limite): fica na fila sem dono. */
  SEM_DISPONIVEL: 'sem_disponivel',
});

/** Por que nada foi feito (`resultado.ignorado`). */
export const IGNORADOS_DO_ROTEAMENTO = Object.freeze({
  DESLIGADO: 'desligado',
  JA_TEM_DONO: 'ja_tem_dono',
  CONVERSA_INEXISTENTE: 'conversa_inexistente',
  CONVERSA_RESOLVIDA: 'conversa_resolvida',
  BOT_ATENDE: 'bot_atende',
});

/** De onde a atribuição automática foi pedida (só para log e histórico). */
export const ORIGENS_DO_ROTEAMENTO = Object.freeze({
  CONVERSA_NOVA: 'conversa_nova',
  TRANSBORDO: 'transbordo',
  REENCAMINHAMENTO: 'reencaminhamento',
});

/** Texto gravado na nota do evento `roteamento` do histórico, por motivo. */
export const NOTAS_DO_ROTEAMENTO = Object.freeze({
  [MOTIVOS_DO_ROTEAMENTO.CARTEIRA]: 'Responsável pelo cliente',
  [MOTIVOS_DO_ROTEAMENTO.FILA]: (nomeDaFila) => `Distribuída pela fila ${nomeDaFila}`,
});

/** Notificação (sino) de quem recebe a conversa pelo roteamento. */
export const NOTIFICACAO_DO_ROTEAMENTO = Object.freeze({
  TIPO: 'conversa_roteada',
  TITULO: 'Nova conversa para você',
  CORPO: {
    [MOTIVOS_DO_ROTEAMENTO.CARTEIRA]: 'Um cliente da sua carteira chamou no atendimento.',
    [MOTIVOS_DO_ROTEAMENTO.FILA]: 'Uma conversa da fila foi passada para você.',
  },
});

/** Mensagens de erro e de aviso das rotas. */
export const MENSAGENS_DO_ROTEAMENTO = Object.freeze({
  FILA_NAO_ENCONTRADA: 'Fila não encontrada',
  NOME_REPETIDO: 'Já existe uma fila com esse nome',
  NOME_OBRIGATORIO: 'Informe o nome da fila',
  NOME_LONGO: `O nome aceita até ${LIMITES_DO_ROTEAMENTO.NOME_DA_FILA} caracteres`,
  FILAS_DEMAIS: `O limite é de ${LIMITES_DO_ROTEAMENTO.FILAS_POR_TENANT} filas`,
  MEMBROS_DEMAIS: `O limite é de ${LIMITES_DO_ROTEAMENTO.MEMBROS_POR_FILA} pessoas por fila`,
  PADRAO_NAO_SAI: 'A fila padrão não pode ser apagada',
  MEMBRO_INVALIDO: 'Escolha pessoas ativas do atendimento (dono ou operador)',
  ATENDENTE_INVALIDO: 'Atendente não encontrado',
  LIMITE_INVALIDO: `Informe um limite de ${LIMITES_DO_ROTEAMENTO.LIMITE_MINIMO} a ${LIMITES_DO_ROTEAMENTO.LIMITE_MAXIMO}, ou deixe sem limite`,
  SEM_PRESENCA: 'Seu perfil não marca presença no atendimento',
});

/** Aviso da atribuição manual que passa do limite (EQP-04: permitida, com aviso). */
export const AVISO_ACIMA_DO_LIMITE = 'acima_do_limite';
