/**
 * @file O orçamento da rodada (S2-D04): lê, pelo C3 v3 e como o BOT do tenant, o orçamento vigente
 * da pessoa da conversa (dados mínimos) e, só com `montar_orcamento` oferecida, a lista curta do
 * catálogo que o bot pode orçar. Devolve o bloco do prompt, as linhas da trava (S2-AJ09) e da
 * precedência (S2-AJ08) e o registro da auditoria. É a porta `lerOrcamentoDaRodada` do
 * orquestrador; nunca lança (erro = sem orçamento e sem lista).
 * @layer service
 */
import { obterApiPublica } from '#core/registry/modules.js';
import { buscarUsuarioBot } from '#core/tenant/usuario-bot.js';
import { DEPENDENCIAS_DO_CRM } from '#modules/nucleo/atendimento/constants.js';
import { ROLES } from '#shared/constants/index.js';

import { PREFIXO_DO_LOG } from '../constants.js';
import { LIMITES_DO_ORCAMENTO_NO_PROMPT } from '../orcamento/constants.js';
import {
  fonteDoOrcamento,
  itensParaOrcar,
  linhasDoOrcamentoParaAPrecedencia,
  linhasDoOrcamentoParaATrava,
  precisaDaListaDoCatalogo,
} from '../orcamento/prompt-do-orcamento.js';

/**
 * @typedef {import('../orcamento/prompt-do-orcamento.js').OrcamentoDaConversa} OrcamentoDaConversa
 * @typedef {{
 *   orcamento: OrcamentoDaConversa | null,
 *   itens: import('../orcamento/prompt-do-orcamento.js').ItemParaOrcar[],
 *   trava: string[],
 *   precedencia: string[],
 *   fonte: { id: string, numero: number, totalCentavos: number } | null,
 * }} OrcamentoDaRodada
 */

/** A rodada sem orçamento: nada muda no prompt nem nas fontes. */
export const SEM_ORCAMENTO = Object.freeze({
  orcamento: null,
  itens: Object.freeze([]),
  trava: Object.freeze([]),
  precedencia: Object.freeze([]),
  fonte: null,
});

/** A API pública do CRM, ou `null` (módulo fora do registro). */
function apiDoCrm() {
  try {
    return /** @type {Record<string, (...args: any[]) => Promise<any>>} */ (
      obterApiPublica(DEPENDENCIAS_DO_CRM.MODULO)
    );
  } catch {
    return null;
  }
}

/**
 * O BOT do tenant (C2), ou `null`.
 *
 * @param {string} tenantId
 */
export async function atorDoBotDoTenant(tenantId) {
  const usuarioId = await buscarUsuarioBot(tenantId);

  return usuarioId
    ? { tenantId, usuarioId, papel: /** @type {'BOT'} */ (ROLES.BOT), origem: 'bot' }
    : null;
}

/**
 * Os itens do catálogo que o bot pode orçar agora (a mesma lista que vai ao prompt). Lança no
 * erro de leitura: quem valida a escolha do modelo recusa.
 *
 * @param {string} tenantId
 * @returns {Promise<import('../orcamento/prompt-do-orcamento.js').ItemParaOrcar[]>}
 */
export async function itensOferecidosParaOrcar(tenantId) {
  const api = apiDoCrm();
  const ator = await atorDoBotDoTenant(tenantId);

  if (typeof api?.listarCatalogo !== 'function' || !ator) {
    return [];
  }

  const { itens } = await api.listarCatalogo(ator, {
    limite: LIMITES_DO_ORCAMENTO_NO_PROMPT.ITENS_LIDOS,
  });

  return itensParaOrcar(itens ?? []);
}

/**
 * O orçamento vigente da pessoa pelo C3 (dados mínimos), ou `null`. Lança no erro.
 *
 * @param {string} tenantId
 * @param {string | null} pessoaId
 * @returns {Promise<OrcamentoDaConversa | null>}
 */
export async function orcamentoVigente(tenantId, pessoaId) {
  const api = apiDoCrm();

  if (!pessoaId || typeof api?.lerOrcamentoVigenteDaPessoa !== 'function') {
    return null;
  }

  const ator = await atorDoBotDoTenant(tenantId);

  return ator ? api.lerOrcamentoVigenteDaPessoa(ator, pessoaId) : null;
}

/**
 * O orçamento da rodada. Lê o vigente sempre que a conversa tem pessoa (é fonte da trava e da
 * precedência mesmo sem ferramenta) e a lista do catálogo só com `montar_orcamento` oferecida.
 * Os blocos do prompt saem de `blocosDoOrcamento` com as ferramentas de cada chamada (a rotina
 * carregada pode restringir). Erro: o que deu para ler.
 *
 * @param {string} tenantId
 * @param {{ pessoaId: string | null, ferramentas: readonly string[] }} pedido
 * @returns {Promise<OrcamentoDaRodada>}
 */
export async function lerOrcamentoDaRodada(tenantId, { pessoaId, ferramentas }) {
  const nomes = ferramentas ?? [];
  const avisar = (oque) => (erro) => {
    console.warn(
      `${PREFIXO_DO_LOG} ${oque} não lido (tenant ${tenantId}): ${/** @type {any} */ (erro)?.code ?? 'erro'}`,
    );

    return null;
  };
  const [orcamento, itens] = await Promise.all([
    orcamentoVigente(tenantId, pessoaId).catch(avisar('orçamento da conversa')),
    precisaDaListaDoCatalogo(nomes)
      ? itensOferecidosParaOrcar(tenantId).catch(avisar('catálogo do orçamento'))
      : null,
  ]);

  if (!orcamento && !itens?.length) {
    return SEM_ORCAMENTO;
  }

  return {
    orcamento,
    itens: itens ?? [],
    trava: linhasDoOrcamentoParaATrava(orcamento),
    precedencia: linhasDoOrcamentoParaAPrecedencia(orcamento),
    fonte: fonteDoOrcamento(orcamento),
  };
}
