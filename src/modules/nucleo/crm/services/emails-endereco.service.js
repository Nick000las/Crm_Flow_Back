/**
 * @file SERVICE: o endereço de e-mail da empresa (M6.4), criado a partir do nome na primeira vez
 * em que alguém precisa dele.
 */
import { recebimentoConfigurado } from '#core/email/recebimento.js';
import { featureAtiva } from '#core/tenant/feature-flags.js';

import { buscarEnderecoPrincipal, criarEndereco } from '../adapters/crm-emails.repository.js';
import { CRM_FEATURES } from '../constants.js';
import { enderecoDoNome } from './emails-regras.js';

const TENTATIVAS = 5;

/** @param {string} tenantId @param {string} nome @returns {Promise<string>} a parte antes do @ */
export async function garantirEndereco(tenantId, nome) {
  for (let tentativa = 0; tentativa < TENTATIVAS; tentativa += 1) {
    const atual = await buscarEnderecoPrincipal(tenantId);

    if (atual) {
      return atual;
    }

    await criarEndereco(tenantId, enderecoDoNome(nome, { comSufixo: tentativa > 0 }));
  }

  throw new Error(`Não foi possível criar o endereço de e-mail do tenant ${tenantId}`);
}

/**
 * O endereço para onde a resposta do cliente volta, se a empresa recebe e-mail pela plataforma.
 *
 * @param {{ tenantId: string, nome: string }} tenant
 * @param {Parameters<typeof recebimentoConfigurado>[0]} config
 * @returns {Promise<string | null>}
 */
export async function enderecoSeRecebe({ tenantId, nome }, config) {
  return recebimentoConfigurado(config) && (await featureAtiva(tenantId, CRM_FEATURES.EMAIL))
    ? garantirEndereco(tenantId, nome)
    : null;
}
