/**
 * @file O que a API pública do CRM (C3 v3) entrega a outro módulo sobre a visibilidade de uma
 * pessoa (S2-B08): a agenda mostra e muda reservas de uma pessoa e precisa saber se ela existe
 * neste tenant e se o papel de quem pede a enxerga (visibilidade por funil, D4), sem importar o
 * CRM. Só metadado: um booleano, nenhum dado da pessoa.
 * @layer service
 */
import { moduloAtivo } from '#core/tenant/module-access.js';

import {
  buscarOportunidade,
  listarIdsDeOportunidadesAbertas,
} from '../adapters/crm-oportunidades.repository.js';
import { buscarLeadPorId, buscarPessoasForaDaLixeira } from '../adapters/leads.repository.js';
import { MODULO_CRM } from '../constants/acesso.js';
import { idDaPessoaSchema } from '../schemas/api-publica.schema.js';
import { validar } from './api-publica.service.js';
import { pessoasVisiveis, pipelinesOcultos } from './visibilidade-pipeline.service.js';

/** Duas já bastam para saber que não é única. */
const QUANTAS_BASTAM = 2;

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

/**
 * A mesma regra para uma lista (a página de quem lista): só as pessoas que o papel enxerga.
 *
 * @param {string} tenantId
 * @param {string[]} pessoaIds
 * @param {string} [papel]
 * @returns {Promise<Set<string>>}
 */
export async function pessoasVisiveisParaOPapel(tenantId, pessoaIds, papel) {
  const ids = [...new Set(pessoaIds)].map((id) => validar(idDaPessoaSchema, id));

  if (ids.length === 0) {
    return new Set();
  }

  return pessoasVisiveis(tenantId, await buscarPessoasForaDaLixeira(tenantId, ids), papel);
}

/**
 * S3-A02: o negócio existe neste tenant (fora da lixeira), o CRM está contratado e o papel vê o
 * funil dele? Com `pessoaId`, o negócio
 * também tem de ser dela. Só um booleano, como o da pessoa.
 *
 * @param {string} tenantId
 * @param {string} oportunidadeId
 * @param {string} [papel]
 * @param {string} [pessoaId]
 * @returns {Promise<boolean>}
 */
export async function oportunidadeVisivelParaOPapel(tenantId, oportunidadeId, papel, pessoaId) {
  if (!(await moduloAtivo(tenantId, MODULO_CRM))) {
    return false;
  }

  const negocio = await buscarOportunidade(tenantId, oportunidadeId);

  if (!negocio || (pessoaId && negocio.lead_id !== pessoaId)) {
    return false;
  }

  return !(await pipelinesOcultos(tenantId, papel)).includes(negocio.pipeline_id);
}

/**
 * S3-A02: o id do único negócio em aberto (não arquivado, fora da lixeira) da pessoa, para a
 * agenda guardar o vínculo. Nenhum, mais de um (contando os de funil oculto) ou CRM não
 * contratado: `null`; nunca se escolhe entre vários.
 *
 * @param {string} tenantId
 * @param {string} pessoaId
 * @returns {Promise<string | null>}
 */
export async function oportunidadeAbertaUnicaDaPessoa(tenantId, pessoaId) {
  const id = validar(idDaPessoaSchema, pessoaId);

  if (!(await moduloAtivo(tenantId, MODULO_CRM))) {
    return null;
  }

  const abertas = await listarIdsDeOportunidadesAbertas(tenantId, id, QUANTAS_BASTAM);

  return abertas.length === 1 ? abertas[0] : null;
}
