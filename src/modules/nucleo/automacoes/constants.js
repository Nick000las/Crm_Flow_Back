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

/**
 * Catálogo de gatilhos (C15). `ganho` (F02): X dias depois do ganho. `sem_resposta` (F03): o lead
 * parou de responder há X horas ou dias. `data_do_campo` (C15 v3): N dias antes ou depois da data
 * de um campo da pessoa. `sem_interacao` (C15 v3): reativação de quem está há N dias sem conversar.
 */
export const QUANDO = Object.freeze({
  ENTROU_NA_ETAPA: 'entrou_na_etapa',
  GANHO: 'ganho',
  SEM_RESPOSTA: 'sem_resposta',
  DATA_DO_CAMPO: 'data_do_campo',
  SEM_INTERACAO: 'sem_interacao',
});

/** Gatilho por data: a mensagem sai N dias antes ou depois da data do campo (0 = no dia). */
export const DIRECOES_DA_DATA = Object.freeze({
  ANTES: 'antes',
  DEPOIS: 'depois',
});

/** Unidades da espera dos gatilhos por tempo. */
export const UNIDADES_DE_ESPERA = Object.freeze({
  HORAS: 'horas',
  DIAS: 'dias',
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
  /** O ganho já aconteceu; a ação espera `executar_em` (S2-F02). */
  AGENDADA: 'agendada',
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
  /** O negócio ganho foi reaberto antes de a ação vencer. */
  REABERTA: 'reaberta',
  /** O gatilho foi desligado ou removido antes de a ação vencer. */
  GATILHO_DESLIGADO: 'gatilho_desligado',
  /** O contato da pessoa foi bloqueado pela equipe (S2-G08): bot e automação calam; a equipe segue. */
  CONTATO_BLOQUEADO: 'contato_bloqueado',
  /** O cliente respondeu: o follow-up para (e nunca sai depois da resposta). */
  CLIENTE_RESPONDEU: 'cliente_respondeu',
  /** A conversa andou (alguém falou com o cliente) desde que o gatilho viu o silêncio. */
  CONVERSA_ANDOU: 'conversa_andou',
  /** Fora do horário de atendimento: a mensagem fica agendada para a próxima abertura. */
  FORA_DO_HORARIO: 'fora_do_horario',
  /** O campo de data da pessoa mudou depois de o gatilho ver. */
  DATA_MUDOU: 'data_mudou',
  /** A pessoa já foi reativada há menos tempo que o intervalo do gatilho. */
  INTERVALO_DE_REATIVACAO: 'intervalo_de_reativacao',
  /** O negócio saiu da etapa do follow-up. */
  SAIU_DA_ETAPA: 'saiu_da_etapa',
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
 * Motivos do atendimento que valem para qualquer pessoa e passam com o tempo: a reativação para a
 * rodada em vez de gastar a vez do resto da base (S3-D03).
 */
export const IMPEDIMENTOS_DO_TEMPLATE = Object.freeze([
  'numero_pausado',
  'template_nao_aprovado',
  'modulo_desligado',
]);

/**
 * Impedimentos passageiros de um gatilho por tempo: a ação volta a `agendada` e tenta de novo, em
 * vez de ficar `pulada`. Opt-out, bloqueio e resposta do cliente continuam definitivos.
 */
export const NOVA_TENTATIVA = Object.freeze({
  MOTIVOS: Object.freeze(['limite_diario', 'numero_pausado', 'template_nao_aprovado']),
  /** Contando a primeira; a contagem fica em `execucoes.resultado.tentativas`. */
  MAXIMO: 3,
  /** Um dia: a janela do limite diário. */
  ESPERA_MS: 24 * 60 * 60 * 1000,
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
  /** Espera do pós-venda (depois do ganho), em horas: de 0 a 60 dias. */
  ESPERA_DO_GANHO_MAXIMA_HORAS: 60 * 24,
  /** Silêncio do lead para o follow-up, em horas: de 1 hora a 30 dias. */
  SILENCIO_MINIMO_HORAS: 1,
  SILENCIO_MAXIMO_HORAS: 30 * 24,
  /** Follow-ups por lead (por gatilho, até o cliente responder): padrão e teto. */
  FOLLOW_UPS_PADRAO: 2,
  FOLLOW_UPS_TETO: 5,
  /** Gatilho por data: até quantos dias antes ou depois. */
  DIAS_DA_DATA_MAXIMO: 365,
  /** Reativação: dias sem interação. */
  SEM_INTERACAO_MINIMO_DIAS: 7,
  SEM_INTERACAO_MAXIMO_DIAS: 730,
  /** Reativação: intervalo mínimo entre duas para a mesma pessoa. */
  INTERVALO_DE_REATIVACAO_PADRAO_DIAS: 30,
  INTERVALO_DE_REATIVACAO_MINIMO_DIAS: 7,
  INTERVALO_DE_REATIVACAO_MAXIMO_DIAS: 365,
  /** Referência do campo de data (chave do sistema ou id do campo personalizado). */
  CAMPO_DE_DATA: 40,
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

/** Gatilhos por tempo (worker): a cada quanto o motor olha o que venceu e quem ficou em silêncio. */
export const VARREDURA = Object.freeze({
  INTERVALO_MS: 60_000,
  /** Ações agendadas que vencem por rodada e por tenant. */
  AGENDADAS_POR_RODADA: 100,
  /** Conversas olhadas por gatilho de follow-up e por rodada. */
  CONVERSAS_POR_GATILHO: 100,
  /**
   * O follow-up só pega conversa cujo silêncio completou a espera há no máximo este tempo: gatilho
   * novo não sai mandando mensagem para quem sumiu há meses (e o worker parado por mais que isso
   * perde a rodada, em vez de atrasar muito).
   */
  CAPTURA_MS: 48 * 60 * 60 * 1000,
  /** Gatilho por data: só a partir desta hora, no fuso da empresa. */
  HORA_LOCAL_DAS_DATAS: 9,
  /** Pessoas lidas por página (gatilho por data e reativação). */
  PESSOAS_POR_PAGINA: 200,
  /** Reativações por gatilho em 24 h: a base parada não é disparada de uma vez. */
  REATIVACOES_POR_DIA: 50,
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
  ESPERA_DO_GANHO: `Use de 0 a ${LIMITES.PRAZO_MAXIMO_DIAS} dias depois do ganho.`,
  ESPERA_DO_SILENCIO: 'Use de 1 hora a 30 dias sem resposta do cliente.',
  ESPERA_OBRIGATORIA: 'Informe quanto tempo depois.',
  ETAPA_DO_GANHO: 'Escolha uma etapa de ganho deste funil.',
  ETAPA_OBRIGATORIA: 'Informe a etapa',
  CAMPO_DE_DATA: 'Escolha um campo de data ativo do CRM.',
  DIRECAO_DA_DATA: 'Escolha antes ou depois da data.',
  ESPERA_DA_DATA: `Use de 0 a ${LIMITES.DIAS_DA_DATA_MAXIMO} dias.`,
  ESPERA_SEM_INTERACAO: `Use de ${LIMITES.SEM_INTERACAO_MINIMO_DIAS} a ${LIMITES.SEM_INTERACAO_MAXIMO_DIAS} dias sem interação.`,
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
