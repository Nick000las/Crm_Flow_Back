/**
 * @file Constantes do módulo `automacoes` (S2-F01, C15 v1): a chave da configuração, o catálogo de
 * gatilhos e ações, a autonomia, os estados e motivos da execução, as travas de segurança fixas
 * (que o dono não desliga) e as mensagens que ensinam o dono.
 */
import { ROLES } from '#shared/constants/index.js';

export const MODULO_AUTOMACOES = 'automacoes';

/** Os módulos que as ações chamam pela API pública (C3 do CRM, envio do atendimento). */
export const DEPENDENCIAS = Object.freeze({
  CRM: 'crm',
  ATENDIMENTO: 'atendimento',
});

/** Id estável da chave (S2-A18; prefixo `automacoes.`). */
export const CHAVE_DOS_GATILHOS = 'automacoes.gatilhos';

/** Catálogo de gatilhos (C15). F02 e F03 entram aqui (ganho, sem resposta). */
export const QUANDO = Object.freeze({
  ENTROU_NA_ETAPA: 'entrou_na_etapa',
});

/** Catálogo de ações (C15). As outras (responsável, rotina, mover etapa) entram depois. */
export const TIPOS_DE_ACAO = Object.freeze({
  CRIAR_TAREFA: 'criar_tarefa',
  ENVIAR_TEMPLATE: 'enviar_template',
});

/** Autonomia por ação, na linguagem do dono: "Faz sozinho", "Pede minha aprovação", "Nunca faz". */
export const AUTONOMIAS = Object.freeze({
  AUTONOMO: 'autonomo',
  APROVACAO: 'aprovacao',
  DESLIGADO: 'desligado',
});

export const ESTADOS_DA_EXECUCAO = Object.freeze({
  PROCESSANDO: 'processando',
  EXECUTADA: 'executada',
  PULADA: 'pulada',
  FALHOU: 'falhou',
  AGUARDANDO_APROVACAO: 'aguardando_aprovacao',
  DESCARTADA: 'descartada',
});

/** `execucoes.motivo`: por que a ação não rodou (código estável; a tela traduz). */
export const MOTIVOS = Object.freeze({
  /** O mesmo gatilho já rodou neste negócio há pouco (anti-laço). */
  LACO: 'laco',
  /** Ações demais no mesmo negócio na última hora (cascata). */
  CASCATA: 'cascata',
  /** A pessoa já recebeu o limite de mensagens automáticas nas últimas 24 h. */
  LIMITE_DIARIO: 'limite_diario',
  OPT_OUT: 'opt_out',
  ANONIMIZADA: 'anonimizada',
  ARQUIVADA: 'arquivada',
  SEM_PESSOA: 'sem_pessoa',
  /** Quem configurou não é mais DONO ativo: ninguém responde pela ação. */
  SEM_RESPONSAVEL: 'sem_responsavel',
  /** O módulo da ação (CRM, atendimento) não está contratado. */
  MODULO_DESLIGADO: 'modulo_desligado',
  SEM_PERMISSAO: 'sem_permissao',
  /** Recusa do outro módulo (sem conversa, template não aprovado...): o código vem dele. */
  RECUSADA: 'recusada',
  /** A aprovação venceu (passou o prazo) ou o dono descartou. */
  APROVACAO_VENCIDA: 'aprovacao_vencida',
  DESCARTADA_PELO_DONO: 'descartada_pelo_dono',
  /** Erro inesperado: o código fica no resultado. */
  ERRO: 'erro',
});

/**
 * Travas de segurança no CÓDIGO (seção 9 do plano): o dono não desliga. O limite diário de
 * mensagens é configuração, mas nunca passa do teto.
 */
export const TRAVAS = Object.freeze({
  /** Mesmo gatilho, mesmo negócio: no máximo uma vez nesta janela (anti-laço). */
  LACO_MS: 30 * 60 * 1000,
  /** Execuções no mesmo negócio (todos os gatilhos) numa hora: acima, cascata. */
  CASCATA_POR_HORA: 12,
  CASCATA_JANELA_MS: 60 * 60 * 1000,
  /** Mensagens automáticas por pessoa em 24 h: padrão e teto absoluto. */
  MENSAGENS_POR_PESSOA_PADRAO: 2,
  MENSAGENS_POR_PESSOA_TETO: 5,
  JANELA_DO_LIMITE_MS: 24 * 60 * 60 * 1000,
  /** Prazo para aprovar uma ação pendente; depois, vence. */
  APROVACAO_MS: 72 * 60 * 60 * 1000,
});

/** Conversões de tempo usadas pelas regras e pela tela. */
export const TEMPO = Object.freeze({
  MS_POR_MINUTO: 60_000,
  MS_POR_HORA: 3_600_000,
  MS_POR_DIA: 86_400_000,
});

export const LIMITES = Object.freeze({
  /** `execucoes.motivo` (VARCHAR 60). */
  MOTIVO: 60,
  /** Gatilhos por tenant (todos os funis). */
  GATILHOS: 100,
  /** Gatilhos na mesma etapa. */
  GATILHOS_POR_ETAPA: 5,
  ACOES_POR_GATILHO: 5,
  /** `crm_option.key`. */
  CHAVE_DA_ETAPA: 120,
  NOME: 80,
  TITULO_DA_TAREFA: 200,
  NOTAS_DA_TAREFA: 500,
  PRAZO_MAXIMO_DIAS: 60,
  /** Linhas por página do histórico. */
  PAGINA: 50,
});

/** O consumidor do outbox do CRM (C1): cursor próprio por tenant. */
export const CONSUMIDOR = Object.freeze({
  NOME: 'automacoes_etapas',
  FONTE: 'crm',
  TIPOS: Object.freeze([
    'deal.created',
    'deal.status_changed',
    'deal.won',
    'deal.lost',
    'deal.reopened',
    'deal.pipeline_changed',
  ]),
  INTERVALO_MS: 5_000,
});

/** O evento novo entra na etapa em que nasceu. */
export const EVENTO_DE_CRIACAO = 'deal.created';

/** Só o DONO grava e aprova; DONO, MASTER e OPERADOR leem (o OPERADOR vê e sugere). */
export const PAPEIS = Object.freeze({
  LER: Object.freeze([ROLES.DONO, ROLES.MASTER, ROLES.OPERADOR]),
  GRAVAR: Object.freeze([ROLES.DONO]),
});

export const PREFIXO_DO_LOG = '[automacoes]';

export const MENSAGENS = Object.freeze({
  REVISAR: 'Revise os gatilhos destacados antes de salvar.',
  FUNIL_INEXISTENTE: 'Este funil não existe ou está desativado. Recarregue a página.',
  ETAPA_INEXISTENTE: 'Esta etapa não existe mais neste funil. Escolha outra etapa.',
  TEMPLATE_INVALIDO:
    'Escolha um template aprovado pela Meta. Os aprovados aparecem em Atendimento → Templates.',
  RESPONSAVEL_INVALIDO: 'Escolha uma pessoa ativa da equipe como responsável.',
  MUITOS: `Configure no máximo ${LIMITES.GATILHOS} gatilhos.`,
  MUITOS_NA_ETAPA: `Cada etapa aceita até ${LIMITES.GATILHOS_POR_ETAPA} gatilhos.`,
  SEM_ACAO: 'Adicione ao menos uma ação: criar tarefa ou enviar template.',
  REPETIDO: 'Cada gatilho tem um id só.',
  OUTRO_FUNIL: 'Este gatilho é de outro funil.',
  EXECUCAO_NAO_ENCONTRADA: 'Esta ação não existe ou já foi decidida.',
  APROVACAO_VENCIDA: 'O prazo para aprovar esta ação acabou. Ela foi descartada.',
});
