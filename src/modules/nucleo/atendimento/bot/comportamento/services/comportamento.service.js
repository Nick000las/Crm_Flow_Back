/**
 * @file O comportamento do bot na rodada (S2-G09): lê a configuração do tenant com padrão seguro
 * (erro = tudo desligado), o id da Meta da mensagem a citar e a folga do anti-loop para a
 * resposta dividida. Nunca lança: cada recurso, se falhar, só deixa a resposta como era antes.
 * @layer service
 */
import { lerConfiguracao } from '#core/configuracao-tenant/configuracao-tenant.service.js';
import { LIMITES_DO_LOOP } from '#modules/nucleo/atendimento/bot/protecao/constants.js';

import {
  contarMensagensDoBot,
  lerIdExternoDaMensagem,
} from '../adapters/comportamento.repository.js';
import { comportamentoDoValor, PADRAO_DO_COMPORTAMENTO } from '../configuracao.js';
import { CHAVE_DO_COMPORTAMENTO, DIVISAO } from '../constants.js';

const PREFIXO_DO_LOG = '[atendimento]';

/**
 * O comportamento em vigor no tenant. Erro de leitura: o padrão (tudo desligado).
 *
 * @param {string} tenantId
 * @returns {Promise<import('../configuracao.js').ComportamentoDoBot>}
 */
export async function lerComportamentoDoBot(tenantId) {
  try {
    return comportamentoDoValor(await lerConfiguracao(tenantId, CHAVE_DO_COMPORTAMENTO));
  } catch {
    console.warn(`${PREFIXO_DO_LOG} comportamento do bot não lido (tenant ${tenantId}): padrão`);

    return PADRAO_DO_COMPORTAMENTO;
  }
}

/**
 * O id da Meta da mensagem que a resposta cita; `null` sem id ou com erro (sai sem citar).
 *
 * @param {string} tenantId
 * @param {{ conversaId: string, mensagemId: string }} pedido
 */
export async function idExternoParaCitar(tenantId, pedido) {
  try {
    return await lerIdExternoDaMensagem(tenantId, pedido);
  } catch {
    return null;
  }
}

/**
 * As mensagens do bot na conversa nas janelas do anti-loop e no dia. Erro: contagem "cheia"
 * (a resposta sai inteira, sem dividir).
 *
 * @param {string} tenantId
 * @param {string} conversaId
 */
export async function mensagensDoBotNaConversa(tenantId, conversaId) {
  try {
    return await contarMensagensDoBot(tenantId, {
      conversaId,
      curtaSegundos: LIMITES_DO_LOOP.JANELA_CURTA_SEGUNDOS,
      longaSegundos: LIMITES_DO_LOOP.JANELA_LONGA_SEGUNDOS,
      diaSegundos: DIVISAO.JANELA_DO_DIA_SEGUNDOS,
    });
  } catch {
    return {
      curta: LIMITES_DO_LOOP.MAX_RESPOSTAS_NA_JANELA_CURTA,
      longa: LIMITES_DO_LOOP.MAX_RESPOSTAS_NA_JANELA_LONGA,
      dia: DIVISAO.MAX_MENSAGENS_DO_BOT_NO_DIA,
    };
  }
}
