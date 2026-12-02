/**
 * @file Serviço de leitura e atualização das ações liberáveis do Assistente no CRM.
 */
import { cacheDel, lerComCache } from '#core/cache/cache.js';
import { AppError, erroDeValidacao } from '#core/errors/app-error.js';
import { featureAtiva } from '#core/tenant/feature-flags.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  listarPermissoesDeAcao,
  salvarPermissoesDeAcao,
} from '../adapters/crm-acao-permissoes.repository.js';
import {
  ACOES_LIBERAVEIS_BOT,
  ACOES_PROIBIDAS_BOT,
  ACOES_SO_GESTAO,
  CRM_FEATURES,
  MENSAGEM_ACAO_NEGADA,
  MENSAGEM_ACAO_NEGADA_BOT,
  PAPEIS_GESTAO,
  PAPEIS_HUMANOS,
  PREFIXO_ACAO_CONFIGURAR,
} from '../constants.js';

/**
 * SERVICE: permissão por ação (C2, docs/bot/contratos.md).
 *
 * - BOT: default-deny. Só executa ação liberável com a flag `crm.assistente`
 *   ligada e linha `permitido = true` em `crm_acao_permissao`. Proibida
 *   (`ACOES_PROIBIDAS_BOT`) nunca, mesmo com linha no banco.
 * - Papéis humanos: o comportamento de hoje (D-S0-5). `configurar.*`,
 *   importar, exportar, mesclar e anonimizar só para gestão; o resto liberado.
 * - Ação desconhecida ou papel desconhecido: negado para todos.
 *
 * Nenhuma rota humana chama `exigir` neste marco: quem usa é a API pública do
 * CRM (C3), com o ator do Assistente.
 *
 * @typedef {import('#core/types/module.js').Ator} Ator
 */

/** As linhas mudam só pelo PUT, que invalida; o TTL cobre uma invalidação perdida. */
const TTL_CACHE_SEGUNDOS = 60;

/** @param {string} tenantId */
const chaveCache = (tenantId) => `crm:acoes:${ROLES.BOT}:${tenantId}`;

const LIBERAVEIS = new Set(ACOES_LIBERAVEIS_BOT.map((item) => item.acao));
const SO_GESTAO = new Set(ACOES_SO_GESTAO);

/** @param {string} acao */
const ehConfiguracao = (acao) =>
  acao.startsWith(PREFIXO_ACAO_CONFIGURAR) && acao.length > PREFIXO_ACAO_CONFIGURAR.length;

/**
 * Ação do catálogo: liberável, proibida ao BOT ou da família `configurar.*`.
 *
 * @param {unknown} acao
 * @returns {acao is string}
 */
export function acaoConhecida(acao) {
  if (typeof acao !== 'string') {
    return false;
  }

  return (
    LIBERAVEIS.has(acao) ||
    ACOES_PROIBIDAS_BOT.some((item) => item.acao === acao) ||
    ehConfiguracao(acao)
  );
}

/**
 * O que o dono liberou para o BOT no tenant: `{ [acao]: permitido }`.
 *
 * @param {string} tenantId
 * @returns {Promise<Record<string, boolean>>}
 */
function permissoesDoBot(tenantId) {
  return lerComCache(chaveCache(tenantId), TTL_CACHE_SEGUNDOS, async () =>
    Object.fromEntries(
      (await listarPermissoesDeAcao(tenantId, ROLES.BOT)).map((linha) => [
        linha.acao,
        linha.permitido,
      ]),
    ),
  );
}

/**
 * @param {Ator} ator
 * @param {string} acao  já conhecida
 */
async function botPode(ator, acao) {
  if (!LIBERAVEIS.has(acao)) {
    return false;
  }

  if (!(await featureAtiva(ator.tenantId, CRM_FEATURES.ASSISTENTE))) {
    return false;
  }

  return (await permissoesDoBot(ator.tenantId))[acao] === true;
}

/**
 * Se o ator pode executar a ação. Nunca rejeita: qualquer falha (ator
 * malformado, banco fora do ar) vira `false`. O `contexto?` do C2 (o
 * registro da ação) entra quando alguma regra depender dele: hoje nenhuma.
 *
 * @param {Ator} ator
 * @param {string} acao  ex.: `pessoa.criar`
 * @returns {Promise<boolean>}
 */
export async function podeExecutar(ator, acao) {
  try {
    if (!ator?.tenantId || !acaoConhecida(acao)) {
      return false;
    }

    if (ator.papel === ROLES.BOT) {
      return await botPode(ator, acao);
    }

    if (!PAPEIS_HUMANOS.includes(/** @type {any} */ (ator.papel))) {
      return false;
    }

    if (ehConfiguracao(acao) || SO_GESTAO.has(acao)) {
      return PAPEIS_GESTAO.includes(/** @type {any} */ (ator.papel));
    }

    return true;
  } catch {
    return false;
  }
}

/**
 * 403 `FORBIDDEN` com `details.acao` se o ator não pode. Para o BOT, o texto
 * aprovado ("O Assistente não tem permissão..."); para humano, o do `requireRole`.
 *
 * @param {Ator} ator
 * @param {string} acao
 */
export async function exigir(ator, acao) {
  if (await podeExecutar(ator, acao)) {
    return;
  }

  throw new AppError({
    statusCode: HTTP_STATUS.FORBIDDEN,
    code: ERROR_CODES.FORBIDDEN,
    message: ator?.papel === ROLES.BOT ? MENSAGEM_ACAO_NEGADA_BOT : MENSAGEM_ACAO_NEGADA,
    details: { acao },
  });
}

// ---------------------------------------------------------------------------
// Configuração (Configurações → Assistente)
// ---------------------------------------------------------------------------

/**
 * GET /crm/configuracoes/assistente/acoes.
 *
 * @param {string} tenantId
 * @returns {Promise<{ liberaveis: { acao: string, label: string, permitido: boolean }[], proibidas: { acao: string, label: string }[] }>}
 */
export async function obterAcoesDoAssistente(tenantId) {
  const permissoes = await permissoesDoBot(tenantId);

  return {
    liberaveis: ACOES_LIBERAVEIS_BOT.map(({ acao, label }) => ({
      acao,
      label,
      permitido: permissoes[acao] === true,
    })),
    proibidas: ACOES_PROIBIDAS_BOT.map(({ acao, label }) => ({ acao, label })),
  };
}

/**
 * PUT: grava só as ações enviadas (já validadas pelo schema: só liberáveis).
 *
 * @param {string} tenantId
 * @param {Record<string, boolean>} acoes
 */
export async function salvarAcoesDoAssistente(tenantId, acoes) {
  // A borda já recusa; aqui de novo porque proibida nunca pode virar linha.
  const fora = Object.keys(acoes).find((acao) => !LIBERAVEIS.has(acao));

  if (fora !== undefined) {
    throw erroDeValidacao(`acoes.${fora}`, 'Esta ação não pode ser liberada para o Assistente');
  }

  await salvarPermissoesDeAcao(tenantId, ROLES.BOT, acoes);
  await cacheDel(chaveCache(tenantId));

  return obterAcoesDoAssistente(tenantId);
}
