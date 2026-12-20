/**
 * @file Gancho `autorizarArquivo` do financeiro (C5): quem lê o comprovante de uma baixa.
 */
import { ROLES } from '#shared/constants/index.js';

import { MODULO_FINANCEIRO } from '../constants.js';

/**
 * Só o DONO do tenant do arquivo lê o comprovante (o financeiro é só do DONO).
 *
 * @param {import('#core/types/module.js').Ator} ator
 * @param {{ arquivoId: string, tenantId: string, modulo: string }} arquivo
 * @returns {boolean}
 */
export function autorizarArquivo(ator, arquivo) {
  return (
    arquivo?.modulo === MODULO_FINANCEIRO &&
    typeof ator?.tenantId === 'string' &&
    ator.tenantId === arquivo.tenantId &&
    ator.papel === ROLES.DONO
  );
}
