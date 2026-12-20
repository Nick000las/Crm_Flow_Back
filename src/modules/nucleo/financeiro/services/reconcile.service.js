/**
 * @file Reconcile do financeiro (M7.1): semeia as categorias padrão, de forma idempotente.
 */
import { semearCategorias } from '../adapters/cadastros.repository.js';
import { CATEGORIAS_PADRAO } from '../constants.js';

const PASSOS = Object.freeze([
  {
    nome: 'categorias-padrao',
    executar: async (/** @type {string} */ tenantId) => ({
      criadas: await semearCategorias(tenantId, CATEGORIAS_PADRAO),
    }),
  },
]);

/**
 * Leva o financeiro do tenant ao estado que o código espera. Pode rodar quantas vezes for
 * preciso (contratação, deploy): o que já existe fica.
 *
 * @param {string} tenantId
 * @returns {Promise<{ passo: string, resultado: unknown }[]>}
 */
export async function reconciliarTenant(tenantId) {
  const relatorio = [];

  for (const passo of PASSOS) {
    relatorio.push({ passo: passo.nome, resultado: await passo.executar(tenantId) });
  }

  return relatorio;
}
