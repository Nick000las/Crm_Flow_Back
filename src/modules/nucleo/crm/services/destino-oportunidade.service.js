/**
 * @file SERVICE: o destino (pipeline e etapa) da oportunidade que o Assistente cria, por ação
 * do bot (S1-B07, CRM-03; C3 v2). Configuração da gestão e a leitura que a API pública usa.
 */
import { erroDeValidacao, erroNaoEncontrado } from '#core/errors/app-error.js';

import {
  buscarDestinos,
  removerDestino,
  salvarDestino,
} from '../adapters/crm-destino-oportunidade.repository.js';
import { buscarStatusDoPipeline } from '../adapters/crm-options.repository.js';
import { buscarChaveDaEntrada, buscarPipelines } from '../adapters/crm-pipelines.repository.js';
import {
  ACOES_COM_DESTINO_ROTULADAS,
  CATEGORIAS_STATUS,
  CAUSAS_DESTINO_INVALIDO,
  MENSAGENS_DESTINO_OPORTUNIDADE,
} from '../constants.js';
import { pipelinesOcultos } from './visibilidade-pipeline.service.js';

/**
 * SERVICE: destino da oportunidade do Assistente (tabela da 0094).
 *
 * Pipeline com a etapa Entrada ligada (S2-016): o destino que o Assistente usa é a Entrada, não
 * a etapa gravada. A gravada volta a valer quando a Entrada é desligada.
 *
 * Um destino vale quando o pipeline existe, está ativo e é visível ao papel de
 * quem lê (o BOT trata pipeline oculto como o OPERADOR, D4), e a etapa existe
 * nesse pipeline, está ativa e é aberta (D-C3-3: o bot nunca cria nem move
 * para ganho ou perdido). Pipeline ou status apagados levam a linha junto (FK
 * em cascata); desativados ficam gravados, mas não valem enquanto inativos.
 *
 * @typedef {import('../adapters/crm-destino-oportunidade.repository.js').LinhaDeDestino} LinhaDeDestino
 * @typedef {{ acao: string, pipelineId: string, statusKey: string }} Destino
 */

const ACOES = new Set(ACOES_COM_DESTINO_ROTULADAS.map((item) => item.acao));

/** @param {string} acao */
export const acaoTemDestino = (acao) => ACOES.has(acao);

/** @param {string} acao */
function garantirAcaoConhecida(acao) {
  if (!acaoTemDestino(acao)) {
    throw erroNaoEncontrado(MENSAGENS_DESTINO_OPORTUNIDADE.ACAO_DESCONHECIDA);
  }
}

/**
 * Por que a linha não vale para quem não vê os `ocultos`. `null`: vale.
 *
 * @param {LinhaDeDestino} linha
 * @param {string[]} ocultos
 * @returns {string | null}
 */
function causaDaLinha(linha, ocultos) {
  if (!linha.pipelineAtivo) {
    return CAUSAS_DESTINO_INVALIDO.PIPELINE_INATIVO;
  }

  if (ocultos.includes(linha.pipelineId)) {
    return CAUSAS_DESTINO_INVALIDO.PIPELINE_OCULTO;
  }

  if (linha.etapaAtiva === null) {
    return CAUSAS_DESTINO_INVALIDO.ETAPA_INEXISTENTE;
  }

  if (!linha.etapaAtiva) {
    return CAUSAS_DESTINO_INVALIDO.ETAPA_INATIVA;
  }

  if (linha.etapaCategoria !== CATEGORIAS_STATUS.ABERTO) {
    return CAUSAS_DESTINO_INVALIDO.ETAPA_FECHADA;
  }

  return null;
}

/**
 * O destino que vale para a ação, lido do banco a cada chamada. Sem destino,
 * a `causa` diz por quê.
 *
 * @param {string} tenantId
 * @param {string} acao
 * @param {string | undefined} papel  quem vai usar o destino (o BOT)
 * @returns {Promise<{ destino: Destino, causa: null } | { destino: null, causa: string }>}
 */
export async function resolverDestino(tenantId, acao, papel) {
  if (!acaoTemDestino(acao)) {
    return { destino: null, causa: CAUSAS_DESTINO_INVALIDO.SEM_CONFIGURACAO };
  }

  const [[linha], ocultos] = await Promise.all([
    buscarDestinos(tenantId, acao),
    pipelinesOcultos(tenantId, papel),
  ]);

  if (!linha) {
    return { destino: null, causa: CAUSAS_DESTINO_INVALIDO.SEM_CONFIGURACAO };
  }

  const causa = causaDaLinha(linha, ocultos);

  if (causa) {
    return { destino: null, causa };
  }

  const entrada = await buscarChaveDaEntrada(tenantId, linha.pipelineId);

  return {
    destino: {
      acao: linha.acao,
      pipelineId: linha.pipelineId,
      statusKey: entrada ?? linha.statusKey,
    },
    causa: null,
  };
}

/**
 * GET da tela do dono (S1-B08): cada ação com o destino gravado e se ele vale
 * para o Assistente (visto como o BOT: pipeline oculto ao operador não vale).
 *
 * @param {string} tenantId
 * @returns {Promise<{ acoes: { acao: string, label: string, destino: { pipelineId: string, statusKey: string, valido: boolean, causa: string | null, atualizadoEm: Date } | null }[] }>}
 */
export async function listarDestinosDaOportunidade(tenantId) {
  const linhas = await buscarDestinos(tenantId);
  const visiveis = linhas.map((linha) => ({
    linha,
    causa: causaDaLinha(linha, linha.pipelineVisivelOperador ? [] : [linha.pipelineId]),
  }));

  return {
    acoes: ACOES_COM_DESTINO_ROTULADAS.map(({ acao, label }) => {
      const achado = visiveis.find((item) => item.linha.acao === acao);

      return {
        acao,
        label,
        destino: achado
          ? {
              pipelineId: achado.linha.pipelineId,
              statusKey: achado.linha.statusKey,
              valido: achado.causa === null,
              causa: achado.causa,
              atualizadoEm: achado.linha.atualizadoEm,
            }
          : null,
      };
    }),
  };
}

/**
 * PUT: grava o destino de uma ação. Só aceita o que vale para o Assistente:
 * pipeline ativo e visível ao operador; etapa aberta e ativa desse pipeline.
 *
 * @param {string} tenantId
 * @param {string} acao
 * @param {{ pipelineId: string, statusKey: string }} entrada
 * @param {string | null} usuarioId
 */
export async function salvarDestinoDaOportunidade(tenantId, acao, entrada, usuarioId) {
  garantirAcaoConhecida(acao);

  const { pipelineId, statusKey } = entrada;
  const pipeline = (await buscarPipelines(tenantId)).find((item) => item.id === pipelineId);

  if (!pipeline || !pipeline.ativo) {
    throw erroDeValidacao('pipelineId', MENSAGENS_DESTINO_OPORTUNIDADE.PIPELINE_INVALIDO);
  }

  if (!pipeline.visivel_operador) {
    throw erroDeValidacao('pipelineId', MENSAGENS_DESTINO_OPORTUNIDADE.PIPELINE_OCULTO);
  }

  const etapa = (await buscarStatusDoPipeline(tenantId, pipelineId)).find(
    (opcao) => opcao.key === statusKey,
  );

  if (!etapa || !etapa.ativo || etapa.category !== CATEGORIAS_STATUS.ABERTO) {
    throw erroDeValidacao('statusKey', MENSAGENS_DESTINO_OPORTUNIDADE.ETAPA_INVALIDA);
  }

  await salvarDestino(tenantId, { acao, pipelineId, statusKey, usuarioId });

  return listarDestinosDaOportunidade(tenantId);
}

/**
 * DELETE: a ação volta a "não configurado" (o bot deixa de criar oportunidade).
 *
 * @param {string} tenantId
 * @param {string} acao
 */
export async function removerDestinoDaOportunidade(tenantId, acao) {
  garantirAcaoConhecida(acao);

  await removerDestino(tenantId, acao);

  return listarDestinosDaOportunidade(tenantId);
}
