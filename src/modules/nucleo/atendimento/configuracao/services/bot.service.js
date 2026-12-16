/**
 * @file Regra da chave do bot (CFG-02): ligado geral e por canal, lido do banco a cada chamada.
 * LIGAR passa pela mesma trava da Conferência da configuração (bloqueio ou caso de ouro reprovado
 * recusam com 409); DESLIGAR é sempre permitido.
 */
import { erroNaoEncontrado } from '#core/errors/app-error.js';
import { exigirBotLigavel } from '#modules/nucleo/atendimento/testes-do-bot/services/conferencia.service.js';

import {
  buscarCanalDoTenant,
  gravarChaveDoCanal,
  gravarChaveGeral,
  lerChaveGeral,
  lerChavesDoBot,
  listarCanaisComChave,
} from '../adapters/bot.repository.js';

const MENSAGEM_CANAL_NAO_ENCONTRADO = 'Canal não encontrado';

/**
 * Porta do bot para o orquestrador: o bot só responde se a chave geral E a do
 * canal estiverem ligadas. Não há cache: desligar vale na próxima mensagem.
 *
 * @param {string} tenantId
 * @param {string} canalId
 * @returns {Promise<boolean>}
 */
export async function botEstaLigado(tenantId, canalId) {
  const chaves = await lerChavesDoBot(tenantId, canalId);

  return chaves.geral && chaves.canal;
}

/**
 * @param {string} tenantId
 * @returns {Promise<{
 *   ligado: boolean,
 *   canais: import('../adapters/bot.repository.js').CanalComChaveDoBot[],
 * }>}
 */
export async function obterConfiguracaoDoBot(tenantId) {
  const ligado = await lerChaveGeral(tenantId);
  const canais = await listarCanaisComChave(tenantId);

  return { ligado, canais };
}

/**
 * Ligar confere antes (409 `BOT_NAO_PODE_LIGAR`); desligar grava direto.
 *
 * @param {string} tenantId
 * @param {{ ligado: boolean, usuarioId: string }} dados
 */
export async function definirBotGeral(tenantId, dados) {
  if (dados.ligado) {
    await exigirBotLigavel(tenantId);
  }

  await gravarChaveGeral(tenantId, dados);

  return obterConfiguracaoDoBot(tenantId);
}

/**
 * Canal de outro tenant ou inexistente: 404, sem gravar. Ligar confere antes (409
 * `BOT_NAO_PODE_LIGAR`); desligar grava direto.
 *
 * @param {string} tenantId
 * @param {string} canalId
 * @param {{ ligado: boolean, usuarioId: string }} dados
 */
export async function definirBotDoCanal(tenantId, canalId, dados) {
  const canal = await buscarCanalDoTenant(tenantId, canalId);

  if (!canal) {
    throw erroNaoEncontrado(MENSAGEM_CANAL_NAO_ENCONTRADO);
  }

  if (dados.ligado) {
    await exigirBotLigavel(tenantId);
  }

  await gravarChaveDoCanal(tenantId, canalId, dados);

  return obterConfiguracaoDoBot(tenantId);
}
