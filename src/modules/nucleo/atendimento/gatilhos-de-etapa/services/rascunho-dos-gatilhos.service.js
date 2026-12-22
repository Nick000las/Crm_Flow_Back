/**
 * @file Rascunho e publicação dos gatilhos de etapa (S3-E04): o rascunho não muda o que o bot faz;
 * publicar confere a revisão, a versão da configuração, as etapas e a configuração como ficaria, e
 * grava uma versão nova (S2-A18).
 * @layer service
 */
import {
  obterConfiguracao,
  salvarConfiguracao,
} from '#core/configuracao-tenant/configuracao-tenant.service.js';
import { AppError } from '#core/errors/app-error.js';
import { CONFLITOS_DA_ROTINA } from '#modules/nucleo/atendimento/rotinas/constants.js';
import {
  conferirCandidato,
  exigirConferenciaLimpa,
} from '#modules/nucleo/atendimento/testes-do-bot/services/conferencia.service.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  apagarRascunhoDosGatilhos,
  apagarRascunhoDosGatilhosNaTransacao,
  buscarRascunhoDosGatilhos,
  buscarRascunhoDosGatilhosNaTransacao,
  comTransacaoDoRascunhoDosGatilhos,
  gravarRascunhoDosGatilhos,
  travarRascunhoDosGatilhos,
} from '../adapters/rascunho-dos-gatilhos.repository.js';
import { CHAVE_DOS_GATILHOS_DE_ETAPA } from '../constants.js';
import { conferirEtapasDosGatilhos, obterGatilhosDeEtapa } from './gatilhos.service.js';

/**
 * @typedef {import('./gatilhos.service.js').AtorDoDono} AtorDoDono
 * @typedef {import('../adapters/rascunho-dos-gatilhos.repository.js').LinhaDoRascunhoDosGatilhos}
 *   LinhaDoRascunhoDosGatilhos
 */

/**
 * @param {string} codigo
 * @param {string} mensagem
 */
function conflito(codigo, mensagem) {
  return new AppError({
    statusCode: HTTP_STATUS.CONFLICT,
    code: ERROR_CODES.RESOURCE_CONFLICT,
    message: mensagem,
    details: { codigo },
  });
}

const rascunhoDesatualizado = () =>
  conflito(
    CONFLITOS_DA_ROTINA.RASCUNHO_DESATUALIZADO,
    'Este rascunho foi salvo ou descartado em outro lugar. Recarregue para ver o atual',
  );

const versaoDesatualizada = () =>
  conflito(
    CONFLITOS_DA_ROTINA.VERSAO_DESATUALIZADA,
    'As etapas do funil mudaram depois que este rascunho começou. Descarte o rascunho e refaça a mudança',
  );

/** @param {string} tenantId */
async function versaoEmVigor(tenantId) {
  return (await obterConfiguracao(tenantId, CHAVE_DOS_GATILHOS_DE_ETAPA)).versao;
}

/**
 * @param {LinhaDoRascunhoDosGatilhos | null} linha
 * @param {number} versao
 */
function naResposta(linha, versao) {
  return {
    rascunho: linha
      ? {
          etapas: linha.etapas,
          versaoBase: linha.versaoBase,
          revisao: linha.revisao,
          desatualizado: linha.versaoBase !== versao,
          atualizadoEm: linha.atualizadoEm,
        }
      : null,
  };
}

/** @param {string} tenantId */
export async function obterRascunhoDosGatilhos(tenantId) {
  const [linha, versao] = await Promise.all([
    buscarRascunhoDosGatilhos(tenantId),
    versaoEmVigor(tenantId),
  ]);

  return naResposta(linha, versao);
}

/**
 * PUT: confere as etapas como no salvar direto e guarda com a revisão lida (0 = novo).
 * Ao criar, `versaoLida` tem de ser a versão em vigor.
 *
 * @param {string} tenantId
 * @param {{ etapas: unknown, revisao: number, versaoLida?: number,
 *   usuarioId: string | null }} pedido
 */
export async function salvarRascunhoDosGatilhos(
  tenantId,
  { etapas, revisao, versaoLida, usuarioId },
) {
  const [conferidas, versao] = await Promise.all([
    conferirEtapasDosGatilhos(tenantId, etapas),
    versaoEmVigor(tenantId),
  ]);

  const linha = await comTransacaoDoRascunhoDosGatilhos(tenantId, async (tx) => {
    const atual = await buscarRascunhoDosGatilhosNaTransacao(tx, tenantId);

    if ((atual?.revisao ?? 0) !== revisao) {
      throw rascunhoDesatualizado();
    }

    if (!atual && (versaoLida ?? versao) !== versao) {
      throw versaoDesatualizada();
    }

    await gravarRascunhoDosGatilhos(tx, tenantId, {
      etapas: conferidas,
      versaoBase: versao,
      usuarioId,
    });

    return buscarRascunhoDosGatilhosNaTransacao(tx, tenantId);
  });

  return naResposta(linha, versao);
}

/** @param {string} tenantId */
export async function descartarRascunhoDosGatilhos(tenantId) {
  await apagarRascunhoDosGatilhos(tenantId);

  return { removido: true };
}

/**
 * Grava a versão nova só sobre a versão de onde o rascunho partiu e apaga o rascunho na mesma
 * transação, se ele ainda for o publicado: ou valem os dois, ou nenhum.
 *
 * @param {AtorDoDono} ator
 * @param {object[]} etapas
 * @param {LinhaDoRascunhoDosGatilhos} rascunho
 */
async function gravarSobreAVersao(ator, etapas, { versaoBase, revisao }) {
  const { tenantId } = ator;

  try {
    await salvarConfiguracao(tenantId, CHAVE_DOS_GATILHOS_DE_ETAPA, { etapas }, ator, {
      versaoAtual: versaoBase,
      aoGravar: async (tx) => {
        await travarRascunhoDosGatilhos(tx, tenantId);

        if ((await apagarRascunhoDosGatilhosNaTransacao(tx, tenantId, revisao)) === 0) {
          throw rascunhoDesatualizado();
        }
      },
    });
  } catch (erro) {
    const { statusCode, details } = /** @type {any} */ (erro ?? {});

    if (
      statusCode === HTTP_STATUS.CONFLICT &&
      details?.codigo !== CONFLITOS_DA_ROTINA.RASCUNHO_DESATUALIZADO
    ) {
      throw versaoDesatualizada();
    }

    throw erro;
  }
}

/**
 * POST `/publicar`.
 *
 * @param {AtorDoDono} ator
 * @param {{ revisao: number, confirmarAvisos: boolean }} pedido
 */
export async function publicarRascunhoDosGatilhos(ator, { revisao, confirmarAvisos }) {
  const { tenantId } = ator;
  const [linha, versao] = await Promise.all([
    buscarRascunhoDosGatilhos(tenantId),
    versaoEmVigor(tenantId),
  ]);

  if (!linha || linha.revisao !== revisao) {
    throw rascunhoDesatualizado();
  }

  if (linha.versaoBase !== versao) {
    throw versaoDesatualizada();
  }

  const etapas = await conferirEtapasDosGatilhos(tenantId, linha.etapas);
  const conferencia = exigirConferenciaLimpa(await conferirCandidato(tenantId, { etapas }), {
    confirmarAvisos,
  });

  await gravarSobreAVersao(ator, etapas, linha);

  return {
    gatilhos: await obterGatilhosDeEtapa(tenantId),
    conferencia,
    precisaRodarTestes: true,
  };
}
