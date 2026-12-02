/**
 * @file Rotina periódica de retenção e expurgo de conversas e mídias antigas.
 */
import { excluirPorIds } from '#core/armazenamento/armazenamento.js';
import { listarTenantsDoModulo } from '#core/tenant/module-access.js';

import {
  buscarPrazoDeRetencao,
  excluirContatosSemConversa,
  excluirConversas,
  listarArquivosDasConversas,
  listarConversasVencidas,
} from '../adapters/retencao.repository.js';
import { MODULO_ATENDIMENTO } from '../constants.js';

/**
 * SERVICE: retenção das conversas (S0-12, decisão 5 do B8).
 *
 * A conversa cuja última mensagem (ou criação, se nunca teve) passou do prazo
 * do tenant (`tenants.retencao_conversa_meses`; vazio = 18 meses) é excluída
 * com as mensagens e a mídia. O contato que fica sem conversa também sai. O
 * uso de IA fica (a FK zera só `conversa_id`).
 *
 * - Roda em todo tenant que contratou o módulo, ativo ou não: dado vencido sai
 *   de qualquer jeito.
 * - A mídia sai do provedor pelo core (`excluirPorIds`) antes da linha da
 *   conversa, que é o que guarda o `arquivo_id`. Se o provedor falhar, o core
 *   deixa a exclusão pendente e o reprocesso do worker termina.
 * - Em lotes, para não segurar transação grande. Um tenant que falha não para
 *   os outros; a rodada seguinte tenta de novo.
 * - Log só com ids e contagens.
 */

/** Prazo padrão, em meses, quando `retencao_conversa_meses` está vazio. */
export const PRAZO_PADRAO_MESES = 18;

/** Conversas por lote. */
export const LOTE_DA_RETENCAO = 100;

/** Intervalo entre rodadas do worker: uma por dia. */
export const INTERVALO_DA_RETENCAO_MS = 86_400_000;

/**
 * Prazo válido: inteiro positivo; qualquer outra coisa cai no padrão.
 *
 * @param {number | null} meses
 * @returns {number}
 */
export function prazoEmMeses(meses) {
  return typeof meses === 'number' && Number.isInteger(meses) && meses > 0
    ? meses
    : PRAZO_PADRAO_MESES;
}

/** Nome e código do erro, nunca a mensagem. @param {unknown} erro */
function codigoDoErro(erro) {
  const { name, code } = /** @type {{ name?: unknown, code?: unknown }} */ (erro ?? {});

  return [name, code].filter((parte) => typeof parte === 'string' && parte).join('/') || 'erro';
}

/**
 * Aplica a retenção em um tenant, lote a lote, até não restar conversa vencida.
 *
 * @param {string} tenantId
 * @param {Date} agora
 */
async function aplicarNoTenant(tenantId, agora) {
  const meses = prazoEmMeses(await buscarPrazoDeRetencao(tenantId));
  const total = { conversas: 0, mensagens: 0, midias: 0, contatos: 0 };

  for (;;) {
    const vencidas = await listarConversasVencidas(tenantId, {
      agora,
      meses,
      limite: LOTE_DA_RETENCAO,
    });

    if (vencidas.length === 0) {
      break;
    }

    const conversaIds = vencidas.map((conversa) => conversa.id);

    const arquivoIds = await listarArquivosDasConversas(tenantId, conversaIds);

    if (arquivoIds.length > 0) {
      const midias = await excluirPorIds({ tenantId, ids: arquivoIds });

      total.midias += midias.excluidos;
    }

    const apagadas = await excluirConversas(tenantId, conversaIds, { agora, meses });

    total.conversas += apagadas.conversas;
    total.mensagens += apagadas.mensagens;

    total.contatos += await excluirContatosSemConversa(
      tenantId,
      vencidas.map((conversa) => conversa.contatoId),
    );

    // Nada saiu (todas receberam mensagem desde a listagem): evita laço sem fim.
    if (apagadas.conversas === 0) {
      break;
    }
  }

  return total;
}

/**
 * Rodada da retenção em todos os tenants com o módulo.
 *
 * @param {{ agora?: Date }} [opcoes]
 * @returns {Promise<{
 *   tenants: number, conversas: number, mensagens: number, midias: number, contatos: number,
 *   falhas: { tenantId: string, erro: string }[]
 * }>}
 */
export async function aplicarRetencao({ agora = new Date() } = {}) {
  const tenants = await listarTenantsDoModulo(MODULO_ATENDIMENTO);
  const relatorio = { tenants: tenants.length, conversas: 0, mensagens: 0, midias: 0, contatos: 0 };
  /** @type {{ tenantId: string, erro: string }[]} */
  const falhas = [];

  for (const tenantId of tenants) {
    try {
      const total = await aplicarNoTenant(tenantId, agora);

      relatorio.conversas += total.conversas;
      relatorio.mensagens += total.mensagens;
      relatorio.midias += total.midias;
      relatorio.contatos += total.contatos;

      if (total.conversas > 0) {
        console.info(
          `[atendimento] retenção do tenant ${tenantId}: ${total.conversas} conversa(s), ${total.mensagens} mensagem(ns), ${total.midias} mídia(s), ${total.contatos} contato(s)`,
        );
      }
    } catch (erro) {
      falhas.push({ tenantId, erro: codigoDoErro(erro) });
      console.error(`[atendimento] retenção do tenant ${tenantId} falhou: ${codigoDoErro(erro)}`);
    }
  }

  return { ...relatorio, falhas };
}
