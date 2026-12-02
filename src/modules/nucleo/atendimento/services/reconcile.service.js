/**
 * @file Reconciliação de metadados iniciais do módulo de atendimento por tenant.
 */
import { featureAtiva } from '#core/tenant/feature-flags.js';
import { moduloAtivo } from '#core/tenant/module-access.js';
import { buscarUsuarioBot } from '#core/tenant/usuario-bot.js';

import { DEPENDENCIAS_DO_CRM, PENDENCIAS_DO_ATENDIMENTO } from '../constants.js';

/**
 * Reconciliação do Atendimento num tenant (`Module.reconciliar`). O
 * Atendimento não cria o bot: ele nasce só quando o MASTER liga
 * `crm.assistente`. Aqui só se confere que o tenant tem o que o Assistente
 * precisa (módulo `crm` ativo, `crm.assistente` ligada e o usuário bot) e se
 * relata o que falta, por código. Não escreve nada e não falha por falta.
 *
 * @typedef {object} RelatorioDoAtendimento
 * @property {boolean} crmAtivo
 * @property {boolean} assistenteLigado
 * @property {boolean} botExiste
 * @property {string[]} pendencias  códigos de `PENDENCIAS_DO_ATENDIMENTO`
 */

/**
 * @param {string} tenantId
 * @returns {Promise<RelatorioDoAtendimento>}
 */
export async function reconciliarTenant(tenantId) {
  const crmAtivo = await moduloAtivo(tenantId, DEPENDENCIAS_DO_CRM.MODULO);
  const assistenteLigado = await featureAtiva(tenantId, DEPENDENCIAS_DO_CRM.FEATURE_ASSISTENTE);
  const botExiste = (await buscarUsuarioBot(tenantId)) !== null;

  const pendencias = [];

  if (!crmAtivo) {
    pendencias.push(PENDENCIAS_DO_ATENDIMENTO.CRM_INATIVO);
  }

  if (!assistenteLigado) {
    pendencias.push(PENDENCIAS_DO_ATENDIMENTO.ASSISTENTE_DESLIGADO);
  }

  if (!botExiste) {
    pendencias.push(PENDENCIAS_DO_ATENDIMENTO.BOT_AUSENTE);
  }

  return { crmAtivo, assistenteLigado, botExiste, pendencias };
}
