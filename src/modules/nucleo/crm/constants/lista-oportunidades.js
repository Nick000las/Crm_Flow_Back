/**
 * @file Lista de oportunidades (S2-012, `GET /crm/oportunidades`): situações, ordens e tamanhos de página.
 */
import { ORDENS_DO_QUADRO } from './oportunidades.js';

/**
 * Situação da oportunidade na lista. O padrão não traz arquivadas nem a lixeira (P9); as outras
 * duas pedem a flag `crm.arquivo`, como na lista de pessoas.
 */
export const SITUACOES_DA_LISTA = Object.freeze({
  ATIVAS: 'ativas',
  ARQUIVADAS: 'arquivadas',
  LIXEIRA: 'lixeira',
});

export const LISTA_SITUACOES_DA_LISTA = Object.freeze(Object.values(SITUACOES_DA_LISTA));

/**
 * Ordens da lista: as do quadro (`campo` = só quem vê o campo ordena por ele) mais título e última
 * interação. `coluna` é texto fixo sobre a leitura do quadro (`l`), nunca vem do cliente.
 */
export const ORDENS_DA_LISTA = Object.freeze({
  ...ORDENS_DO_QUADRO,
  titulo: Object.freeze({
    coluna: "lower(COALESCE(NULLIF(l.deal_titulo, ''), l.nome))",
    tipo: 'text',
  }),
  ultimaInteracao: Object.freeze({ coluna: 'l.ultima_interacao_em', tipo: 'timestamp' }),
  // S2-E06: a nota da pessoa pela conversa (sem nota, sem valor: vai ao fim).
  pontuacao: Object.freeze({
    coluna:
      '(SELECT pc.score FROM modulo_crm.lead_pontuacao_conversa pc WHERE pc.tenant_id = l.tenant_id AND pc.lead_id = l.id)',
    tipo: 'numeric',
  }),
});

/** Última atualização, mais recente primeiro: a mesma da D2 do quadro. */
export const ORDEM_PADRAO_DA_LISTA = Object.freeze({ campo: 'atualizadoEm', direcao: 'desc' });

export const LIMITES_DA_LISTA = Object.freeze({
  TAMANHO_PADRAO: 25,
  TAMANHO_MAXIMO: 100,
  BUSCA: 120,
  ETAPA: 80,
  FAIXA_PONTUACAO: 20,
});
