/**
 * @file Políticas do bot (S2-AJ05) pela camada de configuração (S2-A18): leitura para o
 * orquestrador e o simulador (o valor que vale, já no padrão do segmento se o tenant não gravou),
 * o GET com a prévia do que o modelo recebe, e o PUT do dono, que grava uma versão com o autor.
 * @layer service
 */
import {
  lerConfiguracao,
  obterConfiguracao,
  salvarConfiguracao,
} from '#core/configuracao-tenant/configuracao-tenant.service.js';

import { CHAVE_DAS_POLITICAS, LIMITES_DAS_POLITICAS } from '../politicas.js';
import { linhasDasPoliticas } from '../prompt.js';

/**
 * @typedef {import('#modules/nucleo/atendimento/ferramentas/services/configuracao.service.js').AtorDoDono} AtorDoDono
 */

/**
 * As políticas que valem para o tenant (gravadas ou o padrão do segmento). Usado pelo
 * orquestrador a cada rodada e pelo simulador (que roda o mesmo caminho).
 *
 * @param {string} tenantId
 */
export function lerPoliticasDoTenant(tenantId) {
  return lerConfiguracao(tenantId, CHAVE_DAS_POLITICAS);
}

/**
 * GET do dono: o valor, a origem (tenant ou padrão), quem mudou por último e a prévia das linhas
 * que o bot recebe (a mesma função que monta o prompt).
 *
 * @param {string} tenantId
 */
export async function obterPoliticas(tenantId) {
  const { valor, fonte, segmento, versao, atualizadoEm, atualizadoPor } = await obterConfiguracao(
    tenantId,
    CHAVE_DAS_POLITICAS,
  );

  return {
    politicas: valor,
    fonte,
    segmento,
    versao,
    atualizadoEm,
    atualizadoPor,
    previa: linhasDasPoliticas(valor),
    limites: { cidades: LIMITES_DAS_POLITICAS.CIDADES },
  };
}

/**
 * PUT do dono: a camada A18 valida pelo esquema estrito, grava a versão nova e guarda o autor.
 *
 * @param {AtorDoDono} ator
 * @param {unknown} valor
 */
export async function definirPoliticas(ator, valor) {
  await salvarConfiguracao(ator.tenantId, CHAVE_DAS_POLITICAS, valor, ator);

  return obterPoliticas(ator.tenantId);
}
