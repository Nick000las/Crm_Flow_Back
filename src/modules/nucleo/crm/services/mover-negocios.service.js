/**
 * @file SERVICE: "Mover negócios para…" (S2-009, T7). Esvazia uma etapa do funil movendo, uma
 * a uma, as oportunidades ativas dela para outra etapa do mesmo funil, pelo service único de
 * oportunidade.
 */
import { AppError, erroDeValidacao, erroNaoEncontrado } from '#core/errors/app-error.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  buscarIdsAtivosDaEtapa,
  buscarOportunidade,
  contarOportunidadesPorEtapa,
} from '../adapters/crm-oportunidades.repository.js';
import { buscarStatusDoPipeline } from '../adapters/crm-options.repository.js';
import { buscarPipelines } from '../adapters/crm-pipelines.repository.js';
import { CATEGORIAS_STATUS, MOVER_NEGOCIOS } from '../constants.js';
import { mudarStatusDaOportunidade } from './oportunidades.service.js';

/**
 * SERVICE: "Mover negócios para…" (S2-009, T7).
 *
 * Cada oportunidade passa por `mudarStatusDaOportunidade`, na própria transação: obrigatoriedade
 * do destino (regras do M8), histórico, outbox, atendimento automático e avisos valem como no
 * quadro. Uma que falha não para as outras e vai para `falhas`. O "mover" só alcança as que
 * ainda estão na etapa de origem (`statusEsperado`): se outra pessoa a moveu no meio, é falha
 * por item, e nada é gravado nela.
 *
 * Arquivadas e na lixeira ficam fora (decisão do dono): não são movidas nem geram evento, e
 * contam em `ignorados`. Rodar de novo depois de um resultado parcial só move o que sobrou.
 *
 * @typedef {{ oportunidadeId: string, motivo: string, codigo: string, campos?: Record<string, string[]> }} FalhaAoMover
 * @typedef {{ movidos: number, ignorados: number, falhas: FalhaAoMover[] }} ResultadoDoMover
 */

/**
 * Funil e as duas etapas, conferidos antes de mexer em qualquer oportunidade.
 *
 * @param {string} tenantId
 * @param {{ pipelineId: string, opcaoId: string, destinoOpcaoId: string }} pedido
 */
async function etapasDoMover(tenantId, { pipelineId, opcaoId, destinoOpcaoId }) {
  const pipeline = (await buscarPipelines(tenantId)).find((item) => item.id === pipelineId);

  if (!pipeline) {
    throw erroNaoEncontrado('Funil não encontrado');
  }

  const etapas = await buscarStatusDoPipeline(tenantId, pipelineId);
  const origem = etapas.find((etapa) => etapa.id === opcaoId);

  if (!origem) {
    throw erroNaoEncontrado('Etapa não encontrada neste funil');
  }

  const destino = etapas.find((etapa) => etapa.id === destinoOpcaoId);

  if (!destino) {
    throw erroDeValidacao('destinoOpcaoId', 'Escolha uma etapa deste mesmo funil');
  }

  if (destino.id === origem.id) {
    throw erroDeValidacao('destinoOpcaoId', 'Escolha uma etapa diferente da de origem');
  }

  if (!destino.ativo) {
    throw erroDeValidacao(
      'destinoOpcaoId',
      `"${destino.label}" está desativada: escolha uma etapa ativa ou reative-a antes`,
    );
  }

  return { origem, destino };
}

/**
 * Destino perdido pede o motivo uma vez, para todos: sem ele, cada oportunidade falharia na
 * regra do sistema "Perdido exige Motivo".
 *
 * @param {{ label: string, category: string }} destino
 * @param {{ motivoPerda?: string }} campos
 * @returns {{ motivoPerda?: string }}  o que vai junto do status
 */
function camposDoDestino(destino, { motivoPerda }) {
  if (destino.category !== CATEGORIAS_STATUS.PERDIDO) {
    return {};
  }

  if (!motivoPerda) {
    throw erroDeValidacao(
      'campos.motivoPerda',
      `Para mover para "${destino.label}", informe o motivo da perda: ele vale para todos os negócios movidos`,
    );
  }

  return { motivoPerda };
}

/**
 * Só erro de negócio (`AppError`) vai com a mensagem; o resto sai genérico, como no relatório
 * da edição em massa: detalhe de banco não vaza.
 *
 * @param {string} oportunidadeId
 * @param {unknown} erro
 * @returns {FalhaAoMover}
 */
function falhaDoItem(oportunidadeId, erro) {
  if (!(erro instanceof AppError)) {
    return {
      oportunidadeId,
      motivo: 'Não foi possível mover este negócio',
      codigo: ERROR_CODES.INTERNAL_ERROR,
    };
  }

  const mensagens = Object.values(erro.fields ?? {}).flat();

  return {
    oportunidadeId,
    motivo: mensagens.length > 0 ? mensagens.join('; ') : erro.message,
    codigo: erro.code,
    ...(erro.fields && { campos: erro.fields }),
  };
}

/**
 * Arquivada ou excluída no meio do caminho: fica fora, como as que já estavam.
 *
 * @param {string} tenantId
 * @param {string} id
 */
async function saiuDoQuadro(tenantId, id) {
  const deal = await buscarOportunidade(tenantId, id, { incluirExcluidas: true });

  return !deal || Boolean(deal.deleted_at || deal.archived_at);
}

/**
 * @param {string} tenantId
 * @param {{ pipelineId: string, opcaoId: string, destinoOpcaoId: string, campos?: { motivoPerda?: string } }} pedido
 * @param {string | null | undefined} usuarioId
 * @param {{ papel?: string }} [acesso]
 * @returns {Promise<ResultadoDoMover>}
 */
export async function moverNegociosDaEtapa(tenantId, pedido, usuarioId, { papel } = {}) {
  const { origem, destino } = await etapasDoMover(tenantId, pedido);
  const dados = { status: destino.key, ...camposDoDestino(destino, pedido.campos ?? {}) };
  const contagem = await contarOportunidadesPorEtapa(tenantId, pedido.pipelineId);

  /** @type {ResultadoDoMover} */
  const resultado = {
    movidos: 0,
    ignorados: contagem.get(origem.key)?.foraDoQuadro ?? 0,
    falhas: [],
  };
  let depoisDe = null;

  for (;;) {
    const ids = await buscarIdsAtivosDaEtapa(tenantId, {
      pipelineId: pedido.pipelineId,
      status: origem.key,
      depoisDe,
      limite: MOVER_NEGOCIOS.LOTE,
    });

    if (ids.length === 0) {
      return resultado;
    }

    for (const id of ids) {
      try {
        await mudarStatusDaOportunidade(tenantId, id, dados, usuarioId, {
          papel,
          statusEsperado: origem.key,
        });

        resultado.movidos += 1;
      } catch (erro) {
        if (await saiuDoQuadro(tenantId, id)) {
          resultado.ignorados += 1;
        } else {
          resultado.falhas.push(falhaDoItem(id, erro));
        }
      }
    }

    depoisDe = ids.at(-1);
  }
}
