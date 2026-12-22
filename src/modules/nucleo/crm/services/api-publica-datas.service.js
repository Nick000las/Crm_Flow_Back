/**
 * @file O que a API pública do CRM entrega aos gatilhos por data e à reativação (S3-D02 e
 * S3-D03, C15 v3): os campos de data que o dono pode usar, quem tem a data hoje e quem está
 * parado num funil. Só ids e nomes de campo; recebem o tenant, como `podeReceberMarketing`.
 * @layer service
 */
import { moduloAtivo } from '#core/tenant/module-access.js';

import {
  COLUNAS_DE_DATA,
  filtrarPessoasParadas,
  lerDataDaPessoa,
  listarCamposPersonalizadosDeData,
  listarPessoasNaData,
} from '../adapters/crm-datas.repository.js';
import { MODULO_CRM } from '../constants/acesso.js';
import { CAMADA_2_METADADOS } from '../constants/campos.js';
import { idDaPessoaSchema, idDoTenantSchema } from '../schemas/api-publica.schema.js';
import { validar } from './api-publica.service.js';

/** O tenant validado com o CRM contratado, ou `null`. @param {string} tenantId */
async function tenantComCrm(tenantId) {
  const tenant = validar(idDoTenantSchema, tenantId);

  return (await moduloAtivo(tenant, MODULO_CRM)) ? tenant : null;
}

/**
 * @param {string} tenantId
 * @returns {Promise<{ chave: string, nome: string }[]>}
 */
export async function listarCamposDeData(tenantId) {
  const tenant = await tenantComCrm(tenantId);

  if (!tenant) {
    return [];
  }

  return [
    ...Object.keys(COLUNAS_DE_DATA).map((chave) => ({
      chave,
      nome: CAMADA_2_METADADOS[chave].label,
    })),
    ...(await listarCamposPersonalizadosDeData(tenant)),
  ];
}

/**
 * @param {string} tenantId
 * @param {{ campo: string, data: string, pipelineId: string, etapa: string | null,
 *   aposPessoaId: string | null, limite: number }} consulta
 * @returns {Promise<string[]>}
 */
export async function listarPessoasPorData(tenantId, consulta) {
  const tenant = await tenantComCrm(tenantId);
  const campos = tenant ? await listarCamposDeData(tenant) : [];

  // Campo desativado depois de configurar: ninguém.
  return campos.some((campo) => campo.chave === consulta.campo)
    ? listarPessoasNaData(tenant, consulta)
    : [];
}

/**
 * @param {string} tenantId
 * @param {string} pessoaId
 * @param {string} campo
 * @returns {Promise<string | null>}
 */
export async function dataDoCampoDaPessoa(tenantId, pessoaId, campo) {
  const tenant = await tenantComCrm(tenantId);

  return tenant ? lerDataDaPessoa(tenant, validar(idDaPessoaSchema, pessoaId), campo) : null;
}

/**
 * @param {string} tenantId
 * @param {{ pipelineId: string, etapa: string | null, pessoaIds: string[], ate: Date }} consulta
 * @returns {Promise<string[]>}
 */
export async function filtrarPessoasSemInteracao(tenantId, consulta) {
  const tenant = await tenantComCrm(tenantId);

  return tenant ? filtrarPessoasParadas(tenant, consulta) : [];
}
