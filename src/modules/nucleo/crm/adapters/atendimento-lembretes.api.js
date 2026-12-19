/**
 * @file ADAPTER: o atendimento visto pelo CRM no lembrete por WhatsApp (M6.3). Só a API pública
 * do atendimento (`obterApiPublica`), nunca import direto. Sem o módulo contratado ou registrado,
 * não há template nem envio.
 */
import { AppError } from '#core/errors/app-error.js';
import { obterApiPublica } from '#core/registry/modules.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

const MODULO_ATENDIMENTO = 'atendimento';
const MOTIVO_CANAL_INDISPONIVEL = 'canal_indisponivel';

function apiDoAtendimento() {
  try {
    return obterApiPublica(MODULO_ATENDIMENTO);
  } catch {
    return null;
  }
}

/**
 * @typedef {{ id: string, canalId: string, nome: string, categoria: string, corpo: string,
 *   posicoes: number[], posicoesComCampo: number[] }} TemplateDeLembrete
 */

/**
 * @param {string} tenantId
 * @returns {Promise<TemplateDeLembrete[]>}
 */
export async function listarTemplatesDeLembrete(tenantId) {
  return (await apiDoAtendimento()?.listarTemplatesParaLembrete?.(tenantId)) ?? [];
}

/**
 * @param {string} tenantId
 * @param {{ pessoaId: string, telefone: string | null, templateId: string,
 *   valores: Record<string, string> }} pedido
 * @returns {Promise<{ conversaId: string, mensagemId: string }>}
 */
export function enviarTemplateDeLembrete(tenantId, pedido) {
  const api = apiDoAtendimento();

  if (typeof api?.enviarTemplateDeLembrete !== 'function') {
    throw new AppError({
      statusCode: HTTP_STATUS.CONFLICT,
      code: ERROR_CODES.RESOURCE_CONFLICT,
      message: 'O atendimento não está disponível.',
      details: { motivo: MOTIVO_CANAL_INDISPONIVEL },
    });
  }

  return api.enviarTemplateDeLembrete(tenantId, pedido);
}

/**
 * @param {string} tenantId
 * @param {string[]} ids
 * @returns {Promise<{ id: string, estado: string }[]>}
 */
export async function estadoDasMensagens(tenantId, ids) {
  return (await apiDoAtendimento()?.estadoDasMensagens?.(tenantId, ids)) ?? [];
}
