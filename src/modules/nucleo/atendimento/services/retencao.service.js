/**
 * @file Rodada periódica do expurgo: anonimiza as conversas e apaga a mídia que passaram do prazo.
 */
import { excluirPorIds } from '#core/armazenamento/armazenamento.js';
import { listarTenantsDoModulo } from '#core/tenant/module-access.js';

import {
  anonimizarConversasVencidas,
  desligarMidias,
  listarConversasVencidas,
  listarMidiasVencidas,
} from '../adapters/retencao.repository.js';
import { MODULO_ATENDIMENTO } from '../constants.js';
import { lerConfig, registrarExecucao } from '../expurgo/adapters/expurgo.repository.js';

/**
 * SERVICE: expurgo por prazo (S0-12, decisão 5 do B8; S3-F03 trocou apagar por anonimizar).
 *
 * Só no tenant com `config_expurgo.ligado`. O prazo conta da última mensagem da conversa (ou da
 * criação): passado o da mídia, saem os arquivos; passado o da conversa, sai o conteúdo, e o contato perde a identificação se nenhuma conversa dele ainda tem conteúdo. Ficam a conversa, as
 * contagens, o uso de IA e a pessoa do CRM.
 *
 * - Roda em todo tenant que contratou o módulo, ativo ou não: dado vencido sai de qualquer jeito.
 * - O arquivo sai do provedor pelo core (`excluirPorIds`) antes de a mensagem perder o `arquivo_id`. Se
 *   o provedor falhar, o core deixa a exclusão pendente e o reprocesso do worker termina.
 * - Em lotes, para não segurar transação grande. Um tenant que falha não para os outros; a rodada
 *   seguinte tenta de novo. Cada rodada fica em `expurgo_execucoes`, só com contagens.
 * - Log só com ids e contagens.
 */

/** Conversas (ou mensagens com mídia) por lote. */
export const LOTE_DA_RETENCAO = 100;

/** Intervalo entre rodadas do worker: uma por dia. */
export const INTERVALO_DA_RETENCAO_MS = 86_400_000;

/** @typedef {import('../expurgo/adapters/expurgo.repository.js').Contagens} Contagens */

/** @returns {Contagens} */
const zeradas = () => ({ conversas: 0, mensagens: 0, midias: 0, contatos: 0 });

/** Nome e código do erro, nunca a mensagem. @param {unknown} erro */
function codigoDoErro(erro) {
  const { name, code } = /** @type {{ name?: unknown, code?: unknown }} */ (erro ?? {});

  return [name, code].filter((parte) => typeof parte === 'string' && parte).join('/') || 'erro';
}

/**
 * Lote a lote, tira a mídia vencida, inclusive da conversa cujo texto ainda está no prazo.
 *
 * @param {string} tenantId
 * @param {import('../adapters/retencao.repository.js').Filtro} filtro
 * @param {Contagens} total  somado aqui, para a falha no meio não perder o que já foi feito
 */
async function limparMidias(tenantId, filtro, total) {
  for (;;) {
    const vencidas = await listarMidiasVencidas(tenantId, { ...filtro, limite: LOTE_DA_RETENCAO });

    if (vencidas.length === 0) {
      return;
    }

    const ids = [
      ...new Set(vencidas.filter(({ apagavel }) => apagavel).map(({ arquivoId }) => arquivoId)),
    ];

    if (ids.length > 0) {
      await excluirPorIds({ tenantId, ids });
    }

    const desligadas = await desligarMidias(
      tenantId,
      vencidas.map(({ id }) => id),
    );

    total.midias += desligadas;

    // Outra instância limpou o mesmo lote: evita laço sem fim.
    if (desligadas === 0) {
      return;
    }
  }
}

/**
 * Lote a lote, anonimiza as conversas vencidas.
 *
 * @param {string} tenantId
 * @param {import('../adapters/retencao.repository.js').Filtro} filtro
 * @param {Contagens} total
 */
async function limparConversasVencidas(tenantId, filtro, total) {
  for (;;) {
    const vencidas = await listarConversasVencidas(tenantId, {
      ...filtro,
      limite: LOTE_DA_RETENCAO,
    });

    if (vencidas.length === 0) {
      return;
    }

    const limpas = await anonimizarConversasVencidas(tenantId, vencidas, filtro);

    total.conversas += limpas.conversas;
    total.mensagens += limpas.mensagens;
    total.contatos += limpas.contatos;

    // Nada saiu (todas receberam mensagem desde a listagem): evita laço sem fim.
    if (limpas.conversas === 0) {
      return;
    }
  }
}

/**
 * Aplica o expurgo em um tenant e registra a rodada, mesmo a que falhou no meio.
 *
 * @param {string} tenantId
 * @param {Date} agora
 * @returns {Promise<{ total: Contagens, erro: string | null } | null>} `null`: desligado
 */
async function aplicarNoTenant(tenantId, agora) {
  const config = await lerConfig(tenantId);

  if (!config?.ligado) {
    return null;
  }

  const { mesesConversa, mesesMidia } = config;
  const filtro = { agora, mesesConversa, mesesMidia };
  const iniciadaEm = new Date();
  const total = zeradas();
  /** @type {string | null} */
  let erroCodigo = null;

  try {
    await limparMidias(tenantId, filtro, total);
    await limparConversasVencidas(tenantId, filtro, total);
  } catch (erro) {
    erroCodigo = codigoDoErro(erro);
  }

  await registrarExecucao(tenantId, {
    mesesConversa,
    mesesMidia,
    ...total,
    erroCodigo,
    iniciadaEm,
  });

  return { total, erro: erroCodigo };
}

/**
 * Rodada do expurgo em todos os tenants com o módulo. `tenants`: em quantos ele está ligado.
 *
 * @param {{ agora?: Date }} [opcoes]
 * @returns {Promise<Contagens & { tenants: number, falhas: { tenantId: string, erro: string }[] }>}
 */
export async function aplicarRetencao({ agora = new Date() } = {}) {
  const relatorio = { tenants: 0, ...zeradas() };
  /** @type {{ tenantId: string, erro: string }[]} */
  const falhas = [];

  for (const tenantId of await listarTenantsDoModulo(MODULO_ATENDIMENTO)) {
    let erroDoTenant = null;

    try {
      const rodada = await aplicarNoTenant(tenantId, agora);

      if (!rodada) {
        continue;
      }

      const { total } = rodada;

      relatorio.tenants += 1;
      relatorio.conversas += total.conversas;
      relatorio.mensagens += total.mensagens;
      relatorio.midias += total.midias;
      relatorio.contatos += total.contatos;
      erroDoTenant = rodada.erro;

      if (total.conversas > 0 || total.midias > 0) {
        console.info(
          `[atendimento] expurgo do tenant ${tenantId}: ${total.conversas} conversa(s), ${total.mensagens} mensagem(ns), ${total.midias} mídia(s), ${total.contatos} contato(s)`,
        );
      }
    } catch (erro) {
      erroDoTenant = codigoDoErro(erro);
    }

    if (erroDoTenant) {
      falhas.push({ tenantId, erro: erroDoTenant });
      console.error(`[atendimento] expurgo do tenant ${tenantId} falhou: ${erroDoTenant}`);
    }
  }

  return { ...relatorio, falhas };
}
