/**
 * @file O que a API pública do CRM (C3 v3) entrega a outro módulo sobre a visibilidade de uma
 * pessoa (S2-B08): a agenda mostra e muda reservas de uma pessoa e precisa saber se ela existe
 * neste tenant e se o papel de quem pede a enxerga (visibilidade por funil, D4), sem importar o
 * CRM. Só metadado: um booleano, nenhum dado da pessoa.
 * @layer service
 */
import { buscarLeadPorId } from '../adapters/leads.repository.js';
import { idDaPessoaSchema } from '../schemas/api-publica.schema.js';
import { validar } from './api-publica.service.js';
import { pessoasVisiveis } from './visibilidade-pipeline.service.js';

/**
 * A pessoa existe neste tenant (fora da lixeira) e o papel a enxerga? Pessoa oculta ao papel,
 * na lixeira ou de outro tenant: `false`, que quem chama responde como 404.
 *
 * @param {string} tenantId
 * @param {string} pessoaId
 * @param {string} [papel]
 * @returns {Promise<boolean>}
 */
export async function pessoaVisivelParaOPapel(tenantId, pessoaId, papel) {
  const id = validar(idDaPessoaSchema, pessoaId);
  const pessoa = await buscarLeadPorId(tenantId, id);

  if (!pessoa) {
    return false;
  }

  return (await pessoasVisiveis(tenantId, [id], papel)).has(id);
}
