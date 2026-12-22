/**
 * @file Constantes das ferramentas de agenda do bot (S2-B02, C13 sobre o C14): o módulo e a flag
 * da agenda (o atendimento não importa a agenda; só a chama pela API pública), limites da
 * entrada, quantas opções saem e os textos da recusa em linguagem do cliente.
 */

/** O módulo dono (C14) e a flag que a agenda exige em todas as rotas. */
export const DEPENDENCIAS_DA_AGENDA = Object.freeze({
  MODULO: 'agenda',
  FEATURE: 'agenda.base',
});

export const NOMES_DAS_FERRAMENTAS_DA_AGENDA = Object.freeze({
  CONSULTAR: 'consultar_disponibilidade',
  AGENDAR: 'agendar_horario',
  // S2-B05: o "sim" do cliente, remarcar e cancelar (só reservas da pessoa da conversa).
  CONFIRMAR: 'confirmar_agendamento',
  REMARCAR: 'remarcar_agendamento',
  CANCELAR: 'cancelar_agendamento',
  // S3-B02: sem vaga, a pessoa da conversa entra na lista de espera.
  LISTA_DE_ESPERA: 'entrar_na_lista_de_espera',
});

export const LIMITES_DA_AGENDA_NO_BOT = Object.freeze({
  NOME: 120,
  DURACAO_MINIMA: 5,
  DURACAO_MAXIMA: 1440,
  DIAS_PADRAO: 7,
  DIAS_MAXIMO: 14,
  /** Horários oferecidos na consulta e alternativas na recusa ("ofereça duas ou três opções"). */
  OPCOES_DA_CONSULTA: 6,
  /** S3-A05: nomes oferecidos quando o cliente precisa escolher (serviço, unidade, profissional). */
  OPCOES_DA_ESCOLHA: 5,
  ALTERNATIVAS: 3,
  /** Passo usado para achar um profissional livre exatamente no horário pedido. */
  PASSO_DA_BUSCA_MINUTOS: 5,
  CONSULTAR_MS: 10_000,
  /** Reservar espera a trava do recurso (C14): até ~20 s com muitos pedidos no mesmo recurso. */
  AGENDAR_MS: 25_000,
  MS_POR_MINUTO: 60_000,
  MS_POR_DIA: 86_400_000,
  CASAS: 2,
  /**
   * S2-B05: quanto a reserva pendente segura o horário à espera do "sim" do cliente. Uma hora:
   * cobre a conversa e, no modo sombra, a aprovação da equipe; depois o horário volta a ficar livre.
   */
  EXPIRA_PENDENTE_MINUTOS: 60,
  /** Reservas do bot lidas por conversa (as mais recentes) para achar a pendente. */
  AGENDAMENTOS_DA_CONVERSA: 20,
  /** Reservas da pessoa lidas para achar a do pedido (remarcar, cancelar). */
  RESERVAS_DA_PESSOA: 20,
  /** Agendamentos do cliente mostrados ao modelo na rodada. */
  RESERVAS_NO_PROMPT: 5,
  CONFIRMAR_MS: 15_000,
  /** Remarcar espera a trava do recurso, como reservar. */
  REMARCAR_MS: 25_000,
  CANCELAR_MS: 15_000,
});

/** `AAAA-MM-DD` (dia local do negócio). */
export const FORMATO_DO_DIA = /^\d{4}-\d{2}-\d{2}$/u;

/** `AAAA-MM-DDTHH:MM` na hora do negócio, ou ISO com fuso (`Z`, `-03:00`). */
export const FORMATO_DO_HORARIO =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})?$/u;

/** Os motivos do C14 (`details.motivo` do 409) que viram recusa com opções. */
export const MOTIVOS_DA_RECUSA = Object.freeze({
  passado: 'Esse horário já passou.',
  antecedencia_minima: 'Esse horário está muito em cima da hora para agendar.',
  antecedencia_maxima: 'A agenda ainda não está aberta para essa data.',
  fora_do_expediente: 'Esse horário está fora do horário de atendimento.',
  bloqueado: 'A agenda está fechada nesse horário.',
  ocupado: 'Esse horário já está ocupado.',
  limite_do_dia: 'A agenda desse dia já está cheia.',
});

/** Motivos em que as alternativas começam de agora (o horário pedido não serve de referência). */
export const MOTIVOS_QUE_BUSCAM_DE_AGORA = Object.freeze([
  'passado',
  'antecedencia_minima',
  'antecedencia_maxima',
]);

export const DIAS_DA_SEMANA = Object.freeze(['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb']);

export const TEXTOS_DA_AGENDA_NO_BOT = Object.freeze({
  SEM_HORARIO: 'Não encontrei horário livre nesse período.',
  SEM_ALTERNATIVA: 'Não encontrei outro horário livre nos próximos dias.',
  ALTERNATIVAS: 'Horários livres próximos:',
  LIVRES: 'Horários livres:',
});

/**
 * S2-B05: por que a confirmação, a remarcação ou o cancelamento não aconteceu (saída `motivo`),
 * com a frase em linguagem do cliente. Não é falha: a saída diz o que fazer em seguida.
 */
export const MOTIVOS_SEM_RESERVA = Object.freeze({
  sem_reserva_pendente:
    'Não há horário reservado aguardando a confirmação do cliente nesta conversa. Consulte e ofereça os horários de novo.',
  expirada: 'A reserva aguardando confirmação expirou. Consulte e ofereça os horários de novo.',
  mesma_rodada:
    'A reserva acabou de ser feita: confirme só depois que o cliente responder "sim" na próxima mensagem.',
  nao_encontrada: 'Não encontrei agendamento do cliente nesse horário.',
});
