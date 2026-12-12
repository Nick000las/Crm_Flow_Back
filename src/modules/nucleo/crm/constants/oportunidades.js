/**
 * @file Regra de quem assume o atendimento criado pela venda.
 */
/** `crm_event.entidade`. */
export const ENTIDADE_OPORTUNIDADE = 'deal';

/**
 * `crm_event.tipo`. Consumidos no M5 (tempo real). O payload leva só ids e
 * chaves de status: evento não guarda dado pessoal.
 */
export const EVENTOS_OPORTUNIDADE = Object.freeze({
  CRIADA: 'deal.created',
  ATUALIZADA: 'deal.updated',
  STATUS_MUDOU: 'deal.status_changed',
  GANHA: 'deal.won',
  PERDIDA: 'deal.lost',
  REABERTA: 'deal.reopened',
  ARQUIVADA: 'deal.archived',
  DESARQUIVADA: 'deal.unarchived',
  EXCLUIDA: 'deal.deleted',
  RESTAURADA: 'deal.restored',
  // S2-015: trocou de funil. O payload traz o funil e a etapa de origem (`pipelineAnteriorId`,
  // `statusAnterior`) e de destino (`pipelineId`, `status`): o quadro avisa os dois.
  FUNIL_MUDOU: 'deal.pipeline_changed',
});

/** `crm_event.entidade` do que muda na pessoa e aparece nos cards dela. */
export const ENTIDADE_DO_EVENTO_DA_PESSOA = 'person';

/** `crm_event.tipo`. O payload leva só o id: quem recebe relê pela API. */
export const EVENTOS_PESSOA = Object.freeze({
  ATUALIZADA: 'person.updated',
  ARQUIVADA: 'person.archived',
  DESARQUIVADA: 'person.unarchived',
  MESCLADA: 'person.merged',
  ANONIMIZADA: 'person.anonymized',
});

/**
 * Despacho do outbox para quem está com o quadro aberto (M5), pelo cursor do
 * consumidor `quadro` (`#core/eventos`, B1). A reserva e a espera são do core.
 */
export const DESPACHO_DE_EVENTOS = Object.freeze({
  /** Nome do consumidor em `evento_consumidor`. */
  CONSUMIDOR: 'quadro',
  /** Todo tipo: o quadro decide pela entidade o que vira aviso. */
  TIPOS: Object.freeze(['*']),
  /** Mais antigo que isso não é emitido: quem abre o quadro já lê o estado atual. */
  VALIDADE_SEGUNDOS: 300,
});

/**
 * `crm_event.entidade` → `EventoCRM.entidade.tipo` do contrato C1. Entidade
 * fora daqui sai com o próprio nome.
 */
export const ENTIDADE_DO_EVENTO_CRM = Object.freeze({
  deal: 'deal',
  person: 'pessoa',
  form_link: 'form',
  form_submission: 'form',
  // S2-D02: o orçamento do negócio (`EVENTOS_ORCAMENTO`).
  quote: 'orcamento',
});

/**
 * Limpeza diária do outbox (B1): apaga o que todo consumidor que retém
 * eventos já passou, com mais de 7 dias (`#core/eventos`). Às 3h30, depois da
 * purga da lixeira.
 */
export const LIMPEZA_EVENTOS = Object.freeze({
  AGENDAMENTO_ID: 'crm-limpeza-eventos',
  JOB: 'limpeza-eventos',
  CRON: '30 3 * * *',
  FUSO: 'America/Sao_Paulo',
});

/** O que o CRM publica no motor do Kanban (M3). */
export const ROTULOS_DO_QUADRO = Object.freeze({
  BOARD_TYPE: 'crm_oportunidades',
  ENTIDADE: 'oportunidade',
  MOVER: 'mover',
});

/**
 * Ordens do quadro (M4, decisão do dono). `coluna` é texto fixo, nunca vem do
 * cliente. `campo`: só ordena por ele quem o vê, como em busca e filtro.
 */
export const ORDENS_DO_QUADRO = Object.freeze({
  atualizadoEm: Object.freeze({ coluna: 'l.deal_atualizada_em', tipo: 'timestamp' }),
  criadoEm: Object.freeze({ coluna: 'l.deal_criada_em', tipo: 'timestamp' }),
  nome: Object.freeze({ coluna: 'lower(l.nome)', tipo: 'text' }),
  valor: Object.freeze({ coluna: 'l.valor', tipo: 'numeric', campo: 'valor' }),
  dataPrevistaFechamento: Object.freeze({
    coluna: 'l.data_prevista_fechamento',
    tipo: 'timestamp',
    campo: 'dataPrevistaFechamento',
  }),
  probabilidadeFechamento: Object.freeze({
    coluna: 'l.probabilidade_fechamento',
    tipo: 'numeric',
    campo: 'probabilidadeFechamento',
  }),
});

export const DIRECOES_DE_ORDEM = Object.freeze({ ASC: 'asc', DESC: 'desc' });

/** Padrão da D2: última atualização, mais recente primeiro. */
export const ORDEM_PADRAO_DO_QUADRO = Object.freeze({
  campo: 'atualizadoEm',
  direcao: DIRECOES_DE_ORDEM.DESC,
});

/** Selos derivados do CRM a cada leitura; nada fica guardado no Kanban. */
export const SELOS_DO_CARD = Object.freeze({
  ESFRIANDO: 'esfriando',
  ORIGEM_REABERTA: 'origem_reaberta',
  // FM5: alerta de formulário que quem vê o card ainda não marcou como visto.
  ALERTA: 'alerta_formulario',
});

/**
 * Chaves do lead que moram na oportunidade principal (M2.5, F4). `/crm/leads`
 * continua aceitando e devolvendo todas; a gravação vai para `crm_deal`.
 */
export const CAMPOS_COMERCIAIS = Object.freeze([
  'status',
  'funilEstagioId',
  'valor',
  'probabilidadeFechamento',
  'dataPrevistaFechamento',
  'motivoPerda',
  'dataConversao',
]);

/**
 * "Mover negócios para…" (S2-009, T7): o editor de funil esvazia uma etapa em pedaços desse
 * tamanho, cada oportunidade na sua própria transação.
 */
export const MOVER_NEGOCIOS = Object.freeze({ LOTE: 100 });

/** Limites de `crm_deal`: `amount NUMERIC(14, 2)` e `probability_override` de 0 a 100. */
export const LIMITES_OPORTUNIDADE = Object.freeze({
  VALOR_MAXIMO: 999_999_999_999.99,
  PROBABILIDADE_MAXIMA: 100,
  TITULO: 200,
});

/**
 * Campo configurável do CRM → chaves que ele controla na oportunidade. Campo
 * desligado ou oculto para o papel some da resposta, como em `/crm/leads`. A
 * categoria e as datas de fechamento contam o status: ocultam junto.
 */
export const SAIDA_DOS_CAMPOS_DA_OPORTUNIDADE = Object.freeze({
  status: Object.freeze(['status', 'categoria', 'ganhaEm', 'perdidaEm']),
  valor: Object.freeze(['valor']),
  motivoPerda: Object.freeze(['motivoPerda']),
  probabilidadeFechamento: Object.freeze(['probabilidadeFechamento', 'probabilidadeEfetiva']),
  dataPrevistaFechamento: Object.freeze(['dataPrevistaFechamento']),
  dataConversao: Object.freeze(['ganhaEm']),
});

/**
 * Ciclo de vida da pessoa: o gravado (`leads.lifecycle_stage`, `recalcularPessoa`)
 * e o calculado na leitura da tabela (FC4), com a mesma regra.
 */
export const CICLOS_DE_VIDA = Object.freeze({
  LEAD: 'lead',
  OPORTUNIDADE: 'oportunidade',
  CLIENTE: 'cliente',
});

export const LISTA_CICLOS_DE_VIDA = Object.freeze(Object.values(CICLOS_DE_VIDA));

/**
 * FC4: "Cliente desde" e "Última compra" são datas de ganho, como a data de
 * conversão. Quem não vê esse campo não as recebe nem filtra por elas (M13).
 */
export const CAMPO_DAS_DATAS_DO_CICLO = 'dataConversao';

/** As colunas da leitura do lead que acompanham `CAMPO_DAS_DATAS_DO_CICLO`. */
export const COLUNAS_DAS_DATAS_DO_CICLO = Object.freeze(['cliente_desde', 'ultima_compra']);

/** Regra de quem assume o atendimento criado pela venda. */
export const REGRAS_DONO_ATENDIMENTO = Object.freeze({
  PESSOA: 'person_owner',
  USUARIO: 'specific_user',
  NINGUEM: 'none',
});

/** Notificações in-app (sino) emitidas por eventos dos pipelines comercial e de atendimento. */
export const NOTIFICACOES_PIPELINE = Object.freeze({
  MODULO: 'crm',
  ROTA: '/kanban/pipeline',
  ATENDIMENTO_CRIADO: 'crm.atendimento_criado',
  ORIGEM_REABERTA: 'crm.origem_reaberta',
  OPORTUNIDADE_ATRIBUIDA: 'crm.oportunidade_atribuida',
  OPORTUNIDADE_MOVIDA: 'crm.oportunidade_movida',
});
