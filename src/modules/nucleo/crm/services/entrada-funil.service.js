/**
 * @file SERVICE: etapa Entrada opcional do funil (S2-016). Ligada, o funil ganha uma primeira
 * etapa aberta "Entrada", onde nascem as oportunidades do bot, do WhatsApp e da API pública. O
 * time aceita (move para a próxima etapa) ou descarta (arquiva). Desligar leva os negócios para a
 * próxima etapa aberta e desativa a etapa, sem apagar nada.
 */
import { erroDeConflito } from '#core/errors/app-error.js';

import { buscarStatusDoPipeline } from '../adapters/crm-options.repository.js';
import {
  buscarChaveDaEntrada,
  buscarPipelines,
  desligarEtapaEntrada,
  ligarEtapaEntrada,
} from '../adapters/crm-pipelines.repository.js';
import { CATEGORIAS_STATUS, ETAPA_ENTRADA, MENSAGENS_ENTRADA } from '../constants.js';
import { chaveUnica } from './listas.service.js';
import { moverNegociosDaEtapa } from './mover-negocios.service.js';

/**
 * A chave da etapa Entrada onde a oportunidade nasce, quando o funil (o padrão, sem
 * `pipelineId`) tem a Entrada ligada; `null` caso contrário: vale a primeira etapa aberta.
 *
 * @param {string} tenantId
 * @param {string} [pipelineId]
 */
export function etapaDeEntradaDoFunil(tenantId, pipelineId) {
  return buscarChaveDaEntrada(tenantId, pipelineId);
}

/**
 * A etapa onde nasce a pessoa nova do funil padrão quando ele tem a Entrada ligada: a Entrada
 * para quem chega por bot, WhatsApp ou API; a primeira etapa aberta comum para quem é criado à
 * mão ou importado (a Entrada é a primeira etapa aberta, e esses não passam por triagem).
 * `null`: sem Entrada ligada, vale a regra de sempre (a primeira etapa aberta).
 *
 * @param {string} tenantId
 * @param {{ naEntrada: boolean }} nascimento
 */
export async function etapaDeNascimentoDoFunilPadrao(tenantId, { naEntrada }) {
  const entrada = await buscarChaveDaEntrada(tenantId);

  if (!entrada || naEntrada) {
    return entrada;
  }

  const padrao = (await buscarPipelines(tenantId)).find((pipeline) => pipeline.padrao);
  const etapas = padrao ? await buscarStatusDoPipeline(tenantId, padrao.id) : [];

  return (
    etapas.find(
      (etapa) =>
        etapa.key !== entrada && etapa.ativo && etapa.category === CATEGORIAS_STATUS.ABERTO,
    )?.key ?? null
  );
}

/**
 * @param {string} tenantId
 * @param {import('../adapters/crm-pipelines.repository.js').Pipeline} pipeline
 */
export async function ligarEntrada(tenantId, pipeline) {
  const salvo = await ligarEtapaEntrada(tenantId, pipeline.id, {
    nome: ETAPA_ENTRADA.NOME,
    cor: ETAPA_ENTRADA.COR,
    chaveDe: (usadas) => chaveUnica(ETAPA_ENTRADA.CHAVE_BASE, usadas),
  });

  return salvo;
}

/**
 * @param {string} tenantId
 * @param {import('../adapters/crm-pipelines.repository.js').Pipeline} pipeline
 * @param {{ usuarioId?: string, papel?: string }} ator  move os negócios como o gestor que desligou
 */
export async function desligarEntrada(tenantId, pipeline, { usuarioId, papel }) {
  const etapas = await buscarStatusDoPipeline(tenantId, pipeline.id);
  const entrada = etapas.find((etapa) => etapa.key === pipeline.entrada_key);
  const proxima = etapas.find(
    (etapa) =>
      etapa.key !== pipeline.entrada_key &&
      etapa.ativo &&
      etapa.category === CATEGORIAS_STATUS.ABERTO,
  );

  if (!proxima) {
    throw erroDeConflito('entrada', MENSAGENS_ENTRADA.SEM_PROXIMA_ETAPA);
  }

  // Primeiro fecha a porta (nada novo cai na Entrada), depois esvazia, depois desativa a etapa.
  await desligarEtapaEntrada(tenantId, pipeline.id, { desativarEtapa: false });

  if (entrada) {
    const resultado = await moverNegociosDaEtapa(
      tenantId,
      { pipelineId: pipeline.id, opcaoId: entrada.id, destinoOpcaoId: proxima.id },
      usuarioId,
      { papel },
    );

    if (resultado.falhas.length > 0) {
      await ligarEtapaEntrada(tenantId, pipeline.id, {
        nome: ETAPA_ENTRADA.NOME,
        cor: ETAPA_ENTRADA.COR,
        chaveDe: (usadas) => chaveUnica(ETAPA_ENTRADA.CHAVE_BASE, usadas),
      });

      throw erroDeConflito('entrada', MENSAGENS_ENTRADA.NEGOCIOS_NAO_MOVIDOS);
    }
  }

  return desligarEtapaEntrada(tenantId, pipeline.id, { desativarEtapa: true });
}
