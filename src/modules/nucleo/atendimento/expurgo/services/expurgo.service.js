/**
 * @file Configuração do expurgo das conversas antigas (S3-F03, SEG-08): ler, simular, ligar e ver as
 * rodadas. Nasce desligado. Quem limpa é o worker (`services/retencao.service.js`), uma vez por dia.
 * @layer service
 */
import { erroDeConflito } from '#core/errors/app-error.js';
import { simularExpurgo } from '#modules/nucleo/atendimento/adapters/retencao.repository.js';

import {
  gravarConfig,
  gravarSimulacao,
  lerConfig,
  lerPrazoSugerido,
  listarExecucoes,
} from '../adapters/expurgo.repository.js';
import { MENSAGENS_DO_EXPURGO, PRAZOS_DO_EXPURGO } from '../constants.js';

/**
 * @typedef {import('../adapters/expurgo.repository.js').ConfigDoExpurgo} ConfigDoExpurgo
 * @typedef {import('../adapters/expurgo.repository.js').Prazos} Prazos
 */

/**
 * O prazo sugerido a quem nunca configurou: o da plataforma, dentro dos limites, ou 18 meses.
 *
 * @param {number | null} meses
 */
export function prazoSugerido(meses) {
  return typeof meses === 'number' && Number.isInteger(meses) && meses >= PRAZOS_DO_EXPURGO.MINIMO
    ? Math.min(meses, PRAZOS_DO_EXPURGO.MAXIMO)
    : PRAZOS_DO_EXPURGO.PADRAO;
}

/**
 * Ligar, ou encurtar um prazo com o expurgo ligado, apaga dado que hoje fica: só com a simulação
 * destes mesmos prazos feita. Desligar, alongar ou mudar os prazos desligado não exige.
 *
 * @param {ConfigDoExpurgo | null} atual
 * @param {Prazos & { ligado: boolean }} nova
 */
export function exigeSimulacao(atual, nova) {
  if (!nova.ligado) {
    return false;
  }

  const apagaMais =
    !atual?.ligado ||
    nova.mesesConversa < atual.mesesConversa ||
    nova.mesesMidia < atual.mesesMidia;

  return (
    apagaMais &&
    (atual?.simuladaMesesConversa !== nova.mesesConversa ||
      atual?.simuladaMesesMidia !== nova.mesesMidia)
  );
}

/** @param {string} tenantId */
export async function obterExpurgo(tenantId) {
  const config = await lerConfig(tenantId);
  const sugerido = config ? null : prazoSugerido(await lerPrazoSugerido(tenantId));

  return {
    ligado: config?.ligado ?? false,
    mesesConversa: config?.mesesConversa ?? sugerido,
    mesesMidia: config?.mesesMidia ?? sugerido,
    simulacao: config?.simuladaEm
      ? {
          mesesConversa: config.simuladaMesesConversa,
          mesesMidia: config.simuladaMesesMidia,
          em: config.simuladaEm,
        }
      : null,
    limites: { minimo: PRAZOS_DO_EXPURGO.MINIMO, maximo: PRAZOS_DO_EXPURGO.MAXIMO },
  };
}

/**
 * Conta o que a próxima rodada limparia com estes prazos e guarda que foram simulados. Não muda
 * nenhuma conversa.
 *
 * @param {string} tenantId
 * @param {Prazos} prazos
 */
export async function simular(tenantId, { mesesConversa, mesesMidia }) {
  const contagens = await simularExpurgo(tenantId, {
    agora: new Date(),
    mesesConversa,
    mesesMidia,
  });

  await gravarSimulacao(tenantId, {
    mesesConversa,
    mesesMidia,
    padrao: prazoSugerido(await lerPrazoSugerido(tenantId)),
  });

  return contagens;
}

/**
 * @param {string} tenantId
 * @param {Prazos & { ligado: boolean, usuarioId: string }} nova
 */
export async function definirExpurgo(tenantId, nova) {
  const gravou = await gravarConfig(tenantId, nova, (atual) => !exigeSimulacao(atual, nova));

  if (!gravou) {
    throw erroDeConflito('simulacao', MENSAGENS_DO_EXPURGO.SIMULE_ANTES);
  }

  return obterExpurgo(tenantId);
}

/** @param {string} tenantId */
export async function listarExecucoesDoExpurgo(tenantId) {
  return { itens: await listarExecucoes(tenantId) };
}
