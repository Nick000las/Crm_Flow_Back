/**
 * @file Lista inicial do pipeline de Pós-venda (tipo `service`). O primeiro é onde o card nasce quando a venda é
 * ganha (`auto_create_initial_status`). O dono edita em Configurações.
 */
import { SUGESTAO_DIAS_ESFRIAR, SUGESTAO_DIAS_ESFRIAR_ATENDIMENTO } from './inatividade.js';
import { CATEGORIAS_STATUS } from './listas.js';

/** `crm_pipeline.type`. */
export const TIPOS_PIPELINE = Object.freeze({ VENDAS: 'sales', ATENDIMENTO: 'service' });

export const PIPELINES = Object.freeze({
  /** Incluindo Vendas e Pós-venda (D5). Fixo por enquanto, mas vai mudar. */
  LIMITE_POR_TENANT: 5,
  NOME_VENDAS: 'Vendas',
  NOME_ATENDIMENTO: 'Pós-venda',
  /** Quem assume o atendimento criado pela venda: o responsável pela pessoa. */
  DONO_DO_ATENDIMENTO: 'person_owner',
});

/** Etapa Entrada opcional do funil (S2-016): onde nascem as oportunidades do bot, WhatsApp e API. */
export const ETAPA_ENTRADA = Object.freeze({
  NOME: 'Entrada',
  COR: '#8B5CF6',
  CHAVE_BASE: 'entrada',
});

/** Motivo do `409` quando a Entrada não pode ser desligada, e o que ensina. */
export const MENSAGENS_ENTRADA = Object.freeze({
  SEM_PROXIMA_ETAPA:
    'Para desligar a Entrada, o funil precisa de outra etapa aberta e ativa para receber os negócios dela. Crie uma etapa e tente de novo',
  NEGOCIOS_NAO_MOVIDOS:
    'Alguns negócios não puderam sair da Entrada (campo obrigatório da próxima etapa, por exemplo). Resolva ou mova-os no quadro e tente de novo: a Entrada continua ligada',
  ETAPA_FIXA:
    'A etapa Entrada é gerida pelo funil: use "Etapa Entrada" para ligar ou desligar. Ela fica sempre primeira e aberta',
});

const COR_ABERTO = '#3B82F6';
const COR_GANHO = '#22C55E';
const COR_PERDIDO = '#EF4444';

/** Lista inicial de um pipeline de vendas novo: o mínimo para funcionar. Os abertos já nascem com os dias de esfriar (M9). */
export const STATUS_DE_VENDAS_NOVO = Object.freeze([
  {
    key: 'novo',
    label: 'Novo',
    color: COR_ABERTO,
    category: CATEGORIAS_STATUS.ABERTO,
    staleDays: SUGESTAO_DIAS_ESFRIAR.novo,
  },
  { key: 'ganho', label: 'Ganho', color: COR_GANHO, category: CATEGORIAS_STATUS.GANHO },
  { key: 'perdido', label: 'Perdido', color: COR_PERDIDO, category: CATEGORIAS_STATUS.PERDIDO },
]);

/**
 * Lista inicial do pipeline Atendimento. O primeiro é onde o card nasce quando
 * a venda é ganha (`auto_create_initial_status`). O dono edita em Configurações.
 */
export const STATUS_DO_ATENDIMENTO = Object.freeze([
  {
    key: 'aguardando',
    label: 'Aguardando início',
    color: COR_ABERTO,
    category: CATEGORIAS_STATUS.ABERTO,
    staleDays: SUGESTAO_DIAS_ESFRIAR_ATENDIMENTO.aguardando,
  },
  {
    key: 'em_atendimento',
    label: 'Em atendimento',
    color: COR_ABERTO,
    category: CATEGORIAS_STATUS.ABERTO,
    staleDays: SUGESTAO_DIAS_ESFRIAR_ATENDIMENTO.em_atendimento,
  },
  { key: 'concluido', label: 'Concluído', color: COR_GANHO, category: CATEGORIAS_STATUS.GANHO },
  { key: 'cancelado', label: 'Cancelado', color: COR_PERDIDO, category: CATEGORIAS_STATUS.PERDIDO },
]);
