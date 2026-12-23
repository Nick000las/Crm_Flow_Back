/**
 * @file Reconciliação e ativação do usuário técnico BOT e permissões do Assistente no CRM.
 */
import { featureAtiva } from '#core/tenant/feature-flags.js';
import { garantirUsuarioBot } from '#core/tenant/usuario-bot.js';

import { ACOES_INICIAIS_BOT, CRM_FEATURES } from '../constants.js';
import { salvarAcoesDoAssistente } from './acoes.service.js';
import { aoLigarForecast } from './forecast-flag.service.js';

/**
 * SERVICE: o Assistente no CRM (C2). O usuário técnico BOT existe só nos
 * tenants com `crm.assistente`: nasce quando o MASTER liga a flag e o
 * `reconciliar` o garante nos que já a têm. Desligar a flag não apaga nem
 * desativa o bot (ele só para de poder qualquer coisa).
 *
 * @typedef {import('./reconcile.service.js').PassoReconciliacao} PassoReconciliacao
 */

/**
 * Passo do `reconciliar`: o bot nos tenants com a flag. Sem a flag, nada.
 *
 * @type {readonly PassoReconciliacao[]}
 */
export const PASSOS_ASSISTENTE = Object.freeze([
  {
    nome: 'usuario-bot',
    executar: async (tenantId) => ({
      botId: (await featureAtiva(tenantId, CRM_FEATURES.ASSISTENTE))
        ? await garantirUsuarioBot(tenantId)
        : null,
    }),
  },
]);

/**
 * `Module.aoCriarTenant` do CRM: libera ao BOT as ações iniciais. Só tem efeito
 * quando `crm.assistente` ligar. Fica fora do `reconciliar` de propósito: ele
 * roda nas empresas existentes, que não podem mudar.
 *
 * @param {string} tenantId
 */
export function aoCriarTenantNoCrm(tenantId) {
  return salvarAcoesDoAssistente(tenantId, ACOES_INICIAIS_BOT);
}

/**
 * `Module.aoLigarFeatures` do CRM: cada flag que precisa de algo no tenant ao
 * ligar. `crm.forecast` liga os campos dele (FC1); `crm.assistente` cria o bot.
 * Uma falha não impede a outra; a primeira é relançada no fim (o core loga).
 *
 * @param {string} tenantId
 * @param {string[]} chaves  flags do CRM que acabaram de ligar
 */
export async function aoLigarFeaturesDoCrm(tenantId, chaves) {
  const resultados = await Promise.allSettled([
    aoLigarForecast(tenantId, chaves),
    chaves.includes(CRM_FEATURES.ASSISTENTE) ? garantirUsuarioBot(tenantId) : null,
  ]);
  const falha = resultados.find((resultado) => resultado.status === 'rejected');

  if (falha) {
    throw falha.reason;
  }
}
