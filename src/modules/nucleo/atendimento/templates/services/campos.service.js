/**
 * @file Campos do CRM que podem virar variável de template (S1-F03, C10): sempre com o ator BOT,
 * mesmo quando quem cadastra ou envia é uma pessoa.
 */
import { AppError } from '#core/errors/app-error.js';
import { obterApiPublica } from '#core/registry/modules.js';
import { buscarUsuarioBot } from '#core/tenant/usuario-bot.js';
import { DEPENDENCIAS_DO_CRM } from '#modules/nucleo/atendimento/constants.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';

import { camposQueViramTexto } from '../variaveis.js';

/** A API do CRM, se o módulo está registrado e a publica (C3). */
export function apiDoCrm() {
  try {
    return obterApiPublica(DEPENDENCIAS_DO_CRM.MODULO);
  } catch {
    return null;
  }
}

/** @param {string} tenantId */
export async function atorBotDoTenant(tenantId) {
  const usuarioId = await buscarUsuarioBot(tenantId);

  return usuarioId
    ? { tenantId, usuarioId, papel: /** @type {'BOT'} */ (ROLES.BOT), origem: 'bot' }
    : null;
}

/**
 * Os campos que o BOT lê e que viram texto. Sem bot, sem CRM ou com o CRM não contratado: nenhum.
 *
 * @param {string} tenantId
 * @returns {Promise<import('../variaveis.js').CampoDoCrm[]>}
 */
export async function listarCamposDoTemplate(tenantId) {
  const api = apiDoCrm();
  const ator = await atorBotDoTenant(tenantId);

  if (!ator || typeof api?.listarCamposLegiveis !== 'function') {
    return [];
  }

  try {
    const { campos } = await api.listarCamposLegiveis(ator);

    return camposQueViramTexto(campos);
  } catch (erro) {
    if (erro instanceof AppError && erro.statusCode === HTTP_STATUS.FORBIDDEN) {
      return [];
    }

    throw erro;
  }
}
