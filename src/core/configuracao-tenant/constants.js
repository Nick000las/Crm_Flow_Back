/**
 * @file Constantes da configuração por tenant (S2-A18, migration 0106): papéis, segmentos, cache,
 * limites do histórico e as mensagens que ensinam o que fazer.
 */
import { ROLES } from '#shared/constants/index.js';

/** Quem lê e quem edita (plano da Sprint 2, seção 9, regra 13). */
export const PAPEIS_DA_CONFIGURACAO = Object.freeze({
  LER: Object.freeze([ROLES.DONO, ROLES.OPERADOR]),
  EDITAR: Object.freeze([ROLES.DONO]),
});

/**
 * Segmentos com padrão próprio. `generico` é obrigatório em toda chave; os
 * outros são opcionais e, sem valor, caem no `generico`.
 */
export const SEGMENTOS = Object.freeze({
  GENERICO: 'generico',
  CLINICA: 'clinica',
  TATUAGEM: 'tatuagem',
});

export const LISTA_SEGMENTOS = Object.freeze(Object.values(SEGMENTOS));

/**
 * Segmento do tenant, pelo módulo vertical contratado (o tenant ainda não tem
 * um campo de segmento). O primeiro que casar vale; sem vertical, `generico`.
 */
export const SEGMENTO_DO_MODULO = Object.freeze([
  Object.freeze({ modulo: 'tatuagem', segmento: SEGMENTOS.TATUAGEM }),
  Object.freeze({ modulo: 'estetica_capilar', segmento: SEGMENTOS.CLINICA }),
]);

/** Como a versão nasceu (`configuracao_tenant_versao.origem`). */
export const ORIGENS_DA_VERSAO = Object.freeze({
  EDICAO: 'edicao',
  RESTAURACAO: 'restauracao',
});

/** De onde veio o valor lido: gravado pelo tenant ou o padrão do segmento. */
export const FONTES_DO_VALOR = Object.freeze({ TENANT: 'tenant', PADRAO: 'padrao' });

export const CONFIGURACAO_TENANT = Object.freeze({
  /** Cache curto: a gravação invalida na hora; o TTL cobre uma invalidação perdida. */
  TTL_CACHE_SEGUNDOS: 30,
  PREFIXO_CACHE: 'config-tenant',
  /** `chave VARCHAR(100)`; ids no formato `modulo.assunto.item`. */
  MAX_CHAVE: 100,
  PADRAO_CHAVE: /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/,
  HISTORICO_PADRAO: 50,
  HISTORICO_MAXIMO: 100,
});

export const MENSAGENS_DA_CONFIGURACAO = Object.freeze({
  SO_DA_EMPRESA: 'Esta configuração é da empresa: entre com um usuário da empresa para ver.',
  SO_DONO_EDITA:
    'Só o dono da empresa altera esta configuração. Peça ao dono para fazer a mudança.',
  NAO_ENCONTRADA: 'Configuração não encontrada. Confira o nome da configuração.',
  VERSAO_NAO_ENCONTRADA:
    'Essa versão não existe no histórico desta configuração. Escolha uma versão da lista do histórico.',
  CONFLITO:
    'Outra pessoa salvou esta configuração enquanto você editava. Recarregue para ver a versão atual e refaça a sua mudança.',
  VALOR_INVALIDO: 'Revise os campos destacados antes de salvar.',
  /** @param {number} versao */
  VERSAO_INCOMPATIVEL: (versao) =>
    `A versão ${versao} não vale mais com as regras atuais desta configuração e não pode ser restaurada. Escolha uma versão mais recente.`,
});
