/**
 * @file Preferências de interface do usuário autenticado (S2-019 e S2-020): devolve o salvo
 * completado com os padrões e aplica gravações parciais. O dono das preferências é sempre o
 * usuário do token — nunca um id vindo da requisição.
 * @layer service
 */
import { PREFERENCIAS_INTERFACE } from '#core/auth/constants.js';
import { AppError } from '#core/errors/app-error.js';
import { ROLES_VALIDOS } from '#core/types/module.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  buscarPreferencias,
  mesclarPreferencias,
} from '../repositories/preferencias.repository.js';

/**
 * @typedef {{ menu: { recolhido: boolean, gruposAbertos: string[] } }} PreferenciasInterface
 * @typedef {import('#core/types/module.js').TenantContext} TenantContext
 */

/**
 * @param {Pick<TenantContext, 'tenantId' | 'userId'>} contexto
 * @returns {Promise<PreferenciasInterface>}
 */
export async function obterPreferencias({ tenantId, userId }) {
  exigirTenant(tenantId);

  const usuario = await buscarPreferencias({ tenantId, userId });

  if (!usuario || !usuario.ativo || !ROLES_VALIDOS.includes(usuario.role)) {
    throw usuarioInativo();
  }

  return completarComPadroes(usuario.preferencias);
}

/**
 * @param {Pick<TenantContext, 'tenantId' | 'userId'> & {
 *   alteracoes: { menu?: Partial<PreferenciasInterface['menu']> },
 * }} input
 * @returns {Promise<PreferenciasInterface>}
 */
export async function atualizarPreferencias({ tenantId, userId, alteracoes }) {
  exigirTenant(tenantId);

  const atualizado = await mesclarPreferencias({ tenantId, userId, alteracoes });

  if (!atualizado) {
    throw usuarioInativo();
  }

  return completarComPadroes(atualizado.preferencias);
}

/**
 * Completa campo a campo: um valor salvo fora do formato (ex.: gravado por uma
 * versão anterior) volta ao padrão sem derrubar os demais.
 *
 * @param {unknown} salvo
 * @returns {PreferenciasInterface}
 */
export function completarComPadroes(salvo) {
  const padrao = PREFERENCIAS_INTERFACE.PADRAO.menu;
  const menu = ehObjeto(salvo) && ehObjeto(salvo.menu) ? salvo.menu : {};
  const gruposValidos =
    Array.isArray(menu.gruposAbertos) &&
    menu.gruposAbertos.every((grupo) => typeof grupo === 'string');

  return {
    menu: {
      recolhido: typeof menu.recolhido === 'boolean' ? menu.recolhido : padrao.recolhido,
      gruposAbertos: gruposValidos ? [...menu.gruposAbertos] : [...padrao.gruposAbertos],
    },
  };
}

/**
 * Preferências moram na linha do usuário, protegida por RLS do tenant. Token
 * sem tenant (MASTER legado) não tem onde gravar.
 *
 * @param {string | null} tenantId
 */
function exigirTenant(tenantId) {
  if (!tenantId) {
    throw new AppError({
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: ERROR_CODES.FORBIDDEN,
      message: 'Preferências disponíveis apenas para usuários de uma empresa',
    });
  }
}

function usuarioInativo() {
  return new AppError({
    statusCode: HTTP_STATUS.UNAUTHORIZED,
    code: ERROR_CODES.AUTH_USER_INACTIVE,
    message: 'Usuário inativo',
  });
}

/**
 * @param {unknown} valor
 * @returns {valor is Record<string, any>}
 */
function ehObjeto(valor) {
  return typeof valor === 'object' && valor !== null && !Array.isArray(valor);
}
