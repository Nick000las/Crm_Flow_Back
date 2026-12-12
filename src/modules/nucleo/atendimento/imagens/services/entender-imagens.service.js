/**
 * @file Chave por tenant de "entender imagens" (S2-D05): lê e grava, com os limites e a
 * disponibilidade do provedor de visão para a tela.
 * @layer service
 */
import { loadEnv } from '#core/config/env.js';
import { precoDoModelo } from '#modules/nucleo/atendimento/services/uso-ia.calculo.js';

import { gravarChaveDeImagens, lerChaveDeImagens } from '../adapters/imagens.repository.js';
import { LIMITES_DA_LEITURA_DE_IMAGEM } from '../constants.js';

const BYTES_POR_MEGABYTE = 1_048_576;

/** O provedor de visão está configurado neste ambiente (URL, chave e modelo com preço)? */
export function visaoConfigurada() {
  const { IA_BASE_URL: baseUrl, IA_API_KEY: chave, IA_MODELO_VISAO: modelo } = loadEnv();

  return Boolean(baseUrl && chave && modelo && precoDoModelo(modelo));
}

/**
 * `GET`: a chave do tenant, os limites de custo e se o ambiente tem o provedor, para a tela.
 *
 * @param {string} tenantId
 */
export async function obterEntenderImagens(tenantId) {
  return {
    ligado: await lerChaveDeImagens(tenantId),
    disponivel: visaoConfigurada(),
    limites: {
      porConversaNaHora: LIMITES_DA_LEITURA_DE_IMAGEM.POR_CONVERSA_NA_HORA,
      porTenantNoDia: LIMITES_DA_LEITURA_DE_IMAGEM.POR_TENANT_NO_DIA,
      megabytesPorImagem: LIMITES_DA_LEITURA_DE_IMAGEM.BYTES / BYTES_POR_MEGABYTE,
    },
  };
}

/**
 * `PUT`: só o DONO (o controller confere o papel). Nasce desligado.
 *
 * @param {string} tenantId
 * @param {{ ligado: boolean, usuarioId: string }} dados
 */
export async function definirEntenderImagens(tenantId, dados) {
  await gravarChaveDeImagens(tenantId, dados);

  return obterEntenderImagens(tenantId);
}
