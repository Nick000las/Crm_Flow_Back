/**
 * @file Serviço de controle de acesso a arquivos privados do módulo de atendimento.
 */
import { ROLES } from '#shared/constants/index.js';

import { MODULO_ATENDIMENTO } from '../constants.js';

/** Papéis de pessoa logada: o `BOT` fica de fora. */
const PAPEIS_HUMANOS = Object.freeze([ROLES.MASTER, ROLES.DONO, ROLES.OPERADOR]);

/**
 * Gancho `autorizarArquivo` do Atendimento (C5): quem pode ler a mídia de uma
 * conversa. O arquivo tem de ser do módulo `atendimento` e do tenant do ator.
 * Lê quem for:
 *
 * - uma pessoa do tenant (`origem: 'usuario'`, papel humano). Regra provisória
 *   do B5: a conferência por conversa (EQP-06) entra com o S1-E05;
 * - o ator `sistema` (job interno, como o envio de mídia pelo canal, C9
 *   decisão 5). Esse ator só nasce no servidor, nunca de uma requisição.
 *
 * O BOT não lê mídia.
 *
 * @param {import('#core/types/module.js').Ator} ator
 * @param {{ arquivoId: string, tenantId: string, modulo: string }} arquivo
 * @returns {boolean}
 */
export function autorizarArquivo(ator, arquivo) {
  const doTenant =
    arquivo?.modulo === MODULO_ATENDIMENTO &&
    typeof ator?.tenantId === 'string' &&
    ator.tenantId === arquivo.tenantId;

  if (!doTenant) {
    return false;
  }

  if (ator.origem === 'sistema') {
    return true;
  }

  return (
    ator.origem === 'usuario' &&
    typeof ator.usuarioId === 'string' &&
    ator.usuarioId.length > 0 &&
    PAPEIS_HUMANOS.includes(ator.papel)
  );
}
