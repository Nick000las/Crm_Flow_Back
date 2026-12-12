/**
 * @file SERVICE: o resumo da pessoa para o painel lateral da conversa (S2-E03). Um endpoint de
 * leitura que troca quatro chamadas (pessoa, oportunidades, funis e orçamentos) por uma: as
 * oportunidades ABERTAS da pessoa, cada uma com funil, etapa, valor e o orçamento mais recente.
 * Respeita o papel: funil oculto não aparece (D4) e valor oculto sai (campos por papel). O
 * orçamento só vem com a flag `crm.orcamentos`.
 * @layer service
 */
import { erroNaoEncontrado } from '#core/errors/app-error.js';
import { featureAtiva } from '#core/tenant/feature-flags.js';

import { buscarOportunidadesAbertasDaPessoa } from '../adapters/crm-oportunidades.repository.js';
import { listarUltimosOrcamentosDosNegocios } from '../adapters/crm-orcamentos.repository.js';
import { buscarLeadPorId } from '../adapters/leads.repository.js';
import { CRM_FEATURES, MOEDA_DA_OPORTUNIDADE } from '../constants.js';
import { oportunidadeParaOPapel } from './oportunidades.service.js';
import { dataDaColuna, situacaoEfetiva } from './orcamento-calculo.service.js';
import { hojeDoTenant } from './orcamentos.service.js';
import { obterSchemaDoPapel } from './permissoes.service.js';
import { pipelinesOcultos } from './visibilidade-pipeline.service.js';

/** Quantas oportunidades abertas o painel mostra (o resto fica na ficha). */
export const LIMITE_DO_RESUMO_PARA_CONVERSA = 10;

/**
 * @typedef {object} OrcamentoDoResumo
 * @property {string} id
 * @property {number} numero
 * @property {string} situacao  a efetiva (rascunho, enviado, aceito, recusado ou expirado)
 * @property {string} validade  `AAAA-MM-DD`
 * @property {number} totalCentavos
 * @property {string} moeda
 *
 * @typedef {object} OportunidadeDoResumo
 * @property {string} id
 * @property {string} funilId
 * @property {string} funilNome
 * @property {string | null} etapaId  `null` se o papel não vê a etapa
 * @property {string | null} etapaNome
 * @property {number | null} valor  `null` sem valor ou se o papel não vê
 * @property {string} moeda
 * @property {OrcamentoDoResumo | null} orcamento  o de maior número; `null` sem orçamento
 */

/**
 * @param {string} tenantId
 * @param {string} leadId
 * @param {{ papel?: string }} [acesso]
 * @returns {Promise<{ pessoaId: string, oportunidades: OportunidadeDoResumo[], total: number,
 *   comOrcamentos: boolean }>}
 *   `total`: quantas abertas existem (pode passar do que veio)
 */
export async function resumirPessoaParaConversa(tenantId, leadId, { papel } = {}) {
  const [lead, schema, ocultos, comOrcamentos] = await Promise.all([
    buscarLeadPorId(tenantId, leadId),
    obterSchemaDoPapel(tenantId, papel),
    pipelinesOcultos(tenantId, papel),
    featureAtiva(tenantId, CRM_FEATURES.ORCAMENTOS),
  ]);

  if (!lead) {
    throw erroNaoEncontrado('Lead não encontrado');
  }

  const linhas = await buscarOportunidadesAbertasDaPessoa(tenantId, leadId, ocultos);
  const mostradas = linhas.slice(0, LIMITE_DO_RESUMO_PARA_CONVERSA);
  const porNegocio = new Map();

  if (comOrcamentos && mostradas.length > 0) {
    const [hoje, orcamentos] = await Promise.all([
      hojeDoTenant(tenantId),
      listarUltimosOrcamentosDosNegocios(
        tenantId,
        mostradas.map((linha) => linha.id),
      ),
    ]);

    for (const orcamento of orcamentos) {
      const validade = dataDaColuna(orcamento.validade);

      porNegocio.set(orcamento.deal_id, {
        id: orcamento.id,
        numero: orcamento.numero,
        situacao: situacaoEfetiva(orcamento.situacao, validade, hoje),
        validade,
        totalCentavos: orcamento.total_centavos,
        moeda: orcamento.moeda,
      });
    }
  }

  return {
    pessoaId: leadId,
    total: linhas.length,
    comOrcamentos,
    oportunidades: mostradas.map((linha) => {
      const oportunidade = oportunidadeParaOPapel(linha, schema);

      return {
        id: oportunidade.id,
        funilId: oportunidade.pipelineId,
        funilNome: linha.pipeline_nome,
        etapaId: oportunidade.status ?? null,
        etapaNome:
          oportunidade.status === undefined ? null : (linha.etapa_nome ?? oportunidade.status),
        valor: oportunidade.valor ?? null,
        moeda: MOEDA_DA_OPORTUNIDADE,
        orcamento: porNegocio.get(oportunidade.id) ?? null,
      };
    }),
  };
}
