/**
 * @file O que a API pública do CRM (C3, S2-AJ02) entrega do catálogo estruturado ao atendimento:
 * os itens por id, com preço vigente, composição e prazo, para as ferramentas do bot (S2-D04:
 * montar orçamento com item do catálogo) e para quem precisa da fonte de autoridade de preço.
 * Como o `listarCatalogo`, é dado do negócio: não exige ação (D-C3-4), só a flag
 * `crm.catalogo` e o CRM ativo; o tenant vem só do ator.
 * @layer service
 */
import { garantirFeature } from '#core/tenant/feature-flags.js';

import { CRM_FEATURES } from '../constants.js';
import { listarItensDoCatalogoSchema } from '../schemas/catalogo-estruturado.schema.js';
import { validar, validarAtor } from './api-publica.service.js';
import { listarItensDoCatalogoPorTenant } from './catalogo-estruturado.service.js';

/**
 * Os itens do catálogo no formato estruturado (`ItemEstruturado`, docs/bot/contratos.md C3).
 * `ids` ausente = o catálogo inteiro (até 500); `ativos` (padrão `true`) tira inativos e
 * arquivados. Id que não existe, é de outro tenant ou (com `ativos`) está inativo não volta:
 * quem chama compara a lista com o que pediu.
 *
 * @param {import('#core/types/module.js').Ator} ator
 * @param {{ ids?: string[], ativos?: boolean }} [entrada]
 * @returns {Promise<{ itens: import('./catalogo-estruturado-formato.service.js').ItemEstruturado[] }>}
 */
export async function listarItensDoCatalogo(ator, entrada) {
  const { tenantId } = await validarAtor(ator);
  const { ids, ativos } = validar(listarItensDoCatalogoSchema, entrada);

  await garantirFeature(tenantId, CRM_FEATURES.CATALOGO);

  return { itens: await listarItensDoCatalogoPorTenant(tenantId, { ids, ativos }) };
}
