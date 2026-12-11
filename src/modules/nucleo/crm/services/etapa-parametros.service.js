/**
 * @file SERVICE: dias para esfriar e probabilidade padrão da etapa (S2-010) — a única porta de
 * escrita de `crm_option.stale_days` e `default_probability` depois que a etapa existe. As rotas
 * de status do funil, de listas e de inatividade chamam este service.
 * @layer service
 */
import { erroDeValidacao } from '#core/errors/app-error.js';
import { garantirFeature } from '#core/tenant/feature-flags.js';

import { atualizarEtapas } from '../adapters/crm-options.repository.js';
import {
  CATEGORIAS_STATUS,
  CRM_FEATURES,
  DIAS_ESFRIAR,
  PROBABILIDADE_PADRAO,
} from '../constants.js';
import { invalidarSchemaCampos } from './field-schema.service.js';

const PROBABILIDADE_MINIMA = 0;
const PROBABILIDADE_MAXIMA = 100;

/**
 * Regras (decisões do dono e S2-010):
 *
 * - ganho e perdido têm probabilidade fixa (100 e 0); outro valor é 400;
 * - só etapa aberta esfria: dias de 1 a 365 em etapa aberta, `null` desliga em qualquer uma;
 * - campo ausente não mexe na coluna (PUT parcial); `staleDays: null` desliga;
 * - gravar dias (inclusive `null`) exige a flag `crm.inatividade`, conferida uma vez por chamada;
 * - etapa que deixa de ser aberta (vira ganho ou perdido) perde os dias: o service grava
 *   `stale_days = null` na mesma linha, sem exigir a flag (é consequência, não edição dos dias);
 * - tudo num UPDATE só, com `updated_at = now()`, que é a marca do cache do forecast.
 *
 * @typedef {import('../adapters/crm-options.repository.js').OpcaoLista} OpcaoLista
 * @typedef {{
 *   label?: string, color?: string | null, category?: string, ativo?: boolean,
 * }} DemaisCampos  já validados por quem chama (nome livre, categoria sem uso, etc.)
 * @typedef {{
 *   etapa: OpcaoLista,
 *   staleDays?: number | null,
 *   probabilidadePadrao?: number,
 *   demais?: DemaisCampos,
 *   campo?: string,
 * }} AlteracaoDaEtapa  `campo` nomeia o erro de dias (padrão `staleDays`)
 */

/**
 * Uma etapa. Devolve a linha gravada, no formato das respostas de escrita (sem `staleDays`).
 *
 * @param {string} tenantId
 * @param {AlteracaoDaEtapa} alteracao
 * @param {{ pipelineId?: string }} [escopo]  sem ele, o funil padrão
 * @returns {Promise<OpcaoLista | undefined>}
 */
export async function definirParametrosDaEtapa(tenantId, alteracao, escopo = {}) {
  const [gravada] = await definirParametrosDasEtapas(tenantId, [alteracao], escopo);

  return gravada;
}

/**
 * Várias etapas do mesmo funil, num UPDATE só. Valida todas antes de gravar qualquer uma.
 *
 * @param {string} tenantId
 * @param {AlteracaoDaEtapa[]} alteracoes
 * @param {{ pipelineId?: string }} [escopo]
 * @returns {Promise<OpcaoLista[]>}
 */
export async function definirParametrosDasEtapas(tenantId, alteracoes, { pipelineId } = {}) {
  if (alteracoes.length === 0) {
    return [];
  }

  const linhas = alteracoes.map(linhaDaAlteracao);

  if (alteracoes.some((alteracao) => alteracao.staleDays !== undefined)) {
    await garantirFeature(tenantId, CRM_FEATURES.INATIVIDADE);
  }

  const gravadas = await atualizarEtapas(tenantId, linhas, pipelineId);

  await invalidarSchemaCampos(tenantId);

  return gravadas;
}

/**
 * Valida uma alteração e a traduz para a linha do UPDATE.
 *
 * @param {AlteracaoDaEtapa} alteracao
 */
function linhaDaAlteracao({ etapa, staleDays, probabilidadePadrao, demais = {}, campo }) {
  const categoria = demais.category ?? etapa.category;

  validarProbabilidadeDaEtapa(categoria, probabilidadePadrao);
  validarDiasDaEtapa({ categoria, dias: staleDays, label: etapa.label, campo });

  return {
    id: etapa.id,
    ...demais,
    probabilidadePadrao,
    staleDays: diasAposMudanca(etapa.category, categoria, staleDays),
  };
}

/**
 * Etapa que sai de aberto para ganho ou perdido não esfria mais: os dias são limpos.
 *
 * @param {string | null} categoriaAntes
 * @param {string | null} categoriaDepois
 * @param {number | null | undefined} dias
 */
function diasAposMudanca(categoriaAntes, categoriaDepois, dias) {
  const fechou =
    categoriaAntes === CATEGORIAS_STATUS.ABERTO && categoriaDepois !== CATEGORIAS_STATUS.ABERTO;

  if (fechou && dias === undefined) {
    return null;
  }

  return dias;
}

/**
 * Probabilidade padrão: inteiro de 0 a 100; ganho e perdido são fixos (100 e 0).
 *
 * @param {string | null | undefined} categoria  a da etapa depois da mudança
 * @param {number | undefined} probabilidade
 */
export function validarProbabilidadeDaEtapa(categoria, probabilidade) {
  if (probabilidade === undefined) {
    return;
  }

  const valida =
    Number.isInteger(probabilidade) &&
    probabilidade >= PROBABILIDADE_MINIMA &&
    probabilidade <= PROBABILIDADE_MAXIMA;

  if (!valida) {
    throw erroDeValidacao('probabilidadePadrao', 'Informe um número de 0 a 100');
  }

  const fixa = categoria ? PROBABILIDADE_PADRAO.FIXA[categoria] : undefined;

  if (fixa !== undefined && probabilidade !== fixa) {
    throw erroDeValidacao(
      'probabilidadePadrao',
      `Etapa da categoria "${categoria}" tem sempre ${fixa}% de probabilidade`,
    );
  }
}

/**
 * Dias para esfriar: inteiro de 1 a 365, só em etapa aberta. `null` desliga e vale sempre.
 *
 * @param {{ categoria: string | null | undefined, dias: number | null | undefined, label?: string, campo?: string }} dados
 */
export function validarDiasDaEtapa({ categoria, dias, label, campo = 'staleDays' }) {
  if (dias === undefined || dias === null) {
    return;
  }

  const validos = Number.isInteger(dias) && dias >= DIAS_ESFRIAR.MIN && dias <= DIAS_ESFRIAR.MAX;

  if (!validos) {
    throw erroDeValidacao(campo, `Use de ${DIAS_ESFRIAR.MIN} a ${DIAS_ESFRIAR.MAX} dias`);
  }

  if (categoria !== CATEGORIAS_STATUS.ABERTO) {
    const nome = label ? `"${label}"` : 'Esta etapa';

    throw erroDeValidacao(campo, `${nome} é uma etapa fechada (${categoria}) e não esfria`);
  }
}

/**
 * Gravar dias de esfriar (inclusive `null`) exige a flag `crm.inatividade`; sem `staleDays`,
 * a flag não é consultada. Usado também ao criar etapa.
 *
 * @param {string} tenantId
 * @param {number | null | undefined} dias
 */
export async function exigirFlagDosDias(tenantId, dias) {
  if (dias === undefined) {
    return;
  }

  await garantirFeature(tenantId, CRM_FEATURES.INATIVIDADE);
}
