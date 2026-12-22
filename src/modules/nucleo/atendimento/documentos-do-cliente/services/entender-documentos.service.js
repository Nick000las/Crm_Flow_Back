/**
 * @file Chave por tenant de "entender documentos" (S3-F04): lê e grava, com os tetos para a tela.
 * @layer service
 */
import {
  gravarChaveDeDocumentos,
  lerChaveDeDocumentos,
} from '../adapters/entender-documentos.repository.js';
import { LIMITES_DA_LEITURA_DE_DOCUMENTO as LIMITES } from '../constants.js';

const BYTES_POR_MEGABYTE = 1_048_576;

/** @param {string} tenantId */
export async function obterEntenderDocumentos(tenantId) {
  return {
    ligado: await lerChaveDeDocumentos(tenantId),
    limites: {
      megabytesPorDocumento: LIMITES.BYTES / BYTES_POR_MEGABYTE,
      paginas: LIMITES.PAGINAS,
      caracteres: LIMITES.CARACTERES,
      porConversaNaHora: LIMITES.POR_CONVERSA_NA_HORA,
      porTenantNoDia: LIMITES.POR_TENANT_NO_DIA,
    },
  };
}

/**
 * `PUT`: só o DONO (o controller confere o papel). Nasce desligado.
 *
 * @param {string} tenantId
 * @param {{ ligado: boolean, usuarioId: string }} dados
 */
export async function definirEntenderDocumentos(tenantId, dados) {
  await gravarChaveDeDocumentos(tenantId, dados);

  return obterEntenderDocumentos(tenantId);
}
