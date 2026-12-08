/**
 * @file Leitura das tags que o BOT pode propor numa rodada (S1-B09, CRM-05), pela API pública do
 * CRM (`listarTagsDoBot`). A aplicação fica em `vendas.service.js`, com os outros efeitos.
 * @layer service
 */
import { obterApiPublica } from '#core/registry/modules.js';
import { buscarUsuarioBot } from '#core/tenant/usuario-bot.js';
import { DEPENDENCIAS_DO_CRM } from '#modules/nucleo/atendimento/constants.js';
import { ROLES } from '#shared/constants/index.js';

const PREFIXO_DO_LOG = '[atendimento]';

/** A API do CRM, se o módulo está registrado (C3). */
function apiDoCrm() {
  try {
    return obterApiPublica(DEPENDENCIAS_DO_CRM.MODULO);
  } catch {
    return null;
  }
}

/** Só o código do erro, para log. @param {unknown} erro */
function codigoDoErro(erro) {
  const { code, name } = /** @type {{ code?: unknown, name?: unknown }} */ (erro ?? {});

  if (typeof code === 'string' && code) {
    return code;
  }

  return typeof name === 'string' && name ? name : 'erro';
}

/**
 * As tags que o BOT pode propor (C3 v2 `listarTagsDoBot`): ativas, com `tag.alterar` e o campo
 * Tags liberado ao BOT. Sem CRM (ou sem a função), sem bot ou com erro: nenhuma (nada é
 * proposto). É metadado, sem dado de pessoa: o simulador também lê a lista real, e nada é
 * gravado no modo teste.
 *
 * @param {string} tenantId
 * @returns {Promise<import('../tags.js').TagDoBot[]>}
 */
export async function lerTagsDoBot(tenantId) {
  const api = apiDoCrm();

  if (typeof api?.listarTagsDoBot !== 'function') {
    return [];
  }

  try {
    const usuarioId = await buscarUsuarioBot(tenantId);

    if (!usuarioId) {
      return [];
    }

    const ator = { tenantId, usuarioId, papel: /** @type {'BOT'} */ (ROLES.BOT), origem: 'bot' };
    const { tags } = /** @type {{ tags: import('../tags.js').TagDoBot[] }} */ (
      await api.listarTagsDoBot(ator)
    );

    return Array.isArray(tags) ? tags : [];
  } catch (erro) {
    console.warn(`${PREFIXO_DO_LOG} bot sem as tags (tenant ${tenantId}): ${codigoDoErro(erro)}`);

    return [];
  }
}
