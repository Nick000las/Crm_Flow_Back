/**
 * @file Constantes das funções da API pública do CRM que as ferramentas do bot usam (C3 v3,
 * S2-A04, S2-A05 e S2-A06): mover etapa, criar tarefa, atribuir responsável e abrir card de
 * serviço.
 */
import { ROLES } from '#shared/constants/index.js';

/** `details.motivo` dos 409 e 400 destas funções. Lista fechada: o atendimento lê por aqui. */
export const MOTIVOS_DAS_FERRAMENTAS = Object.freeze({
  /** Ganho, perdido ou etapa que para o bot: só executa com uma pessoa aprovando (decisão 7). */
  CONFIRMACAO_HUMANA: 'confirmacao_humana_obrigatoria',
  /** A pessoa tem mais de uma oportunidade aberta: o pedido precisa dizer qual. */
  OPORTUNIDADE_AMBIGUA: 'oportunidade_ambigua',
  /** A pessoa não tem oportunidade aberta e o pedido não disse qual. */
  SEM_OPORTUNIDADE_ABERTA: 'sem_oportunidade_aberta',
  /** A etapa pedida não existe (ou está inativa) no funil da oportunidade. */
  ETAPA_INEXISTENTE: 'etapa_inexistente',
  /** O nome da etapa serve a mais de uma etapa do funil. */
  ETAPA_AMBIGUA: 'etapa_ambigua',
  /** O funil de serviço não existe, está inativo, oculto ou não é de serviço. */
  FUNIL_INDISPONIVEL: 'funil_indisponivel',
  /** O nome do funil serve a mais de um funil de serviço. */
  FUNIL_AMBIGUO: 'funil_ambiguo',
  /** O usuário não existe no tenant, está inativo ou tem papel que não recebe. */
  RESPONSAVEL_INVALIDO: 'responsavel_invalido',
});

/** Papéis que podem ser responsável por pessoa, negócio ou tarefa: nunca MASTER nem BOT. */
export const PAPEIS_QUE_RECEBEM_RESPONSAVEL = Object.freeze([ROLES.DONO, ROLES.OPERADOR]);

/**
 * A etapa que "para o bot ao entrar" (S2-A09): propriedade na leitura da etapa (dublês de teste a
 * usam) ou, em produção, a configuração do C15 v0 abaixo.
 */
export const PROPRIEDADE_PARAR_BOT_DA_ETAPA = 'pararBotAoEntrar';

/**
 * C15 v0 (S2-A09): a chave da configuração por tenant (S2-A18) com os gatilhos de etapa. O dono é
 * o atendimento (que a declara e a valida); o CRM só lê `pararBot` dela pelo core, por este id,
 * sem importar arquivo do atendimento. Formato: `{ etapas: [{ pipelineId, etapa, pararBot,
 * rotinaId }] }` (`etapa` é a chave do status no funil).
 */
export const CHAVE_DOS_GATILHOS_DE_ETAPA = 'atendimento.funil.gatilhos_de_etapa';

/** A tarefa do bot é uma atividade em aberto do tipo `tarefa` (lista "Tipo de atividade"). */
export const TAREFA_DO_BOT = Object.freeze({
  TIPO_ATIVIDADE: 'tarefa',
  MARCA: 'Ref.: tarefa:',
  TITULO_MAXIMO: 200,
  NOTAS_MAXIMAS: 1000,
  CHAVE_MAXIMA: 200,
});

/** Onde a ferramenta lê o tipo do funil de serviço (`crm_pipeline.type`). */
export const TIPO_DO_FUNIL_DE_SERVICO = 'service';

/** Os alvos do "atribuir responsável". */
export const ALVOS_DO_RESPONSAVEL = Object.freeze({
  OPORTUNIDADE: 'oportunidade',
  PESSOA: 'pessoa',
});

/** Tamanhos máximos dos textos que o bot manda nestas funções. */
export const LIMITES_DO_PEDIDO_DO_BOT = Object.freeze({
  ETAPA: 120,
  FUNIL: 120,
  MOTIVO_PERDA: 500,
  TITULO_DO_CARD: 200,
});
