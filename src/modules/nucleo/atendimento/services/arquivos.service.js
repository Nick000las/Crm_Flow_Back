/**
 * @file Serviço de controle de acesso a arquivos privados do módulo de atendimento.
 */
import { ROLES } from '#shared/constants/index.js';

import { MODULO_ATENDIMENTO } from '../constants.js';

/** Papéis de pessoa logada: o `BOT` fica de fora. */
const PAPEIS_HUMANOS = Object.freeze([ROLES.MASTER, ROLES.DONO, ROLES.OPERADOR]);

/**
 * Gancho `autorizarArquivo` do Atendimento (C5): quem pode ler a mídia de uma
 * conversa. Regra provisória do B5, até as telas existirem (B9): libera só
 * quando o arquivo é do módulo `atendimento`, é do tenant do ator e o ator é
 * uma pessoa do tenant (`origem: 'usuario'`, papel humano). O BOT não lê
 * mídia. A conferência por conversa (atribuição, visibilidade) entra com as
 * telas.
 *
 * @param {import('#core/types/module.js').Ator} ator
 * @param {{ arquivoId: string, tenantId: string, modulo: string }} arquivo
 * @returns {boolean}
 */
export function autorizarArquivo(ator, arquivo) {
  return (
    arquivo?.modulo === MODULO_ATENDIMENTO &&
    typeof ator?.tenantId === 'string' &&
    ator.tenantId === arquivo.tenantId &&
    ator.origem === 'usuario' &&
    typeof ator.usuarioId === 'string' &&
    ator.usuarioId.length > 0 &&
    PAPEIS_HUMANOS.includes(ator.papel)
  );
}
