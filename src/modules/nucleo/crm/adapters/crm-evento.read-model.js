/**
 * @file Linha de `modulo_crm.crm_event` → `EventoCRM` do contrato C1 (`#core/types/module.js`), com o `txid` e o `seq` que o core usa como pos…
 */
import { ENTIDADE_DO_EVENTO_CRM } from '../constants.js';

/**
 * Linha de `modulo_crm.crm_event` → `EventoCRM` do contrato C1
 * (`#core/types/module.js`), com o `txid` e o `seq` que o core usa como posição.
 *
 * @typedef {{
 *   id: string, tenant_id: string, tipo: string, entidade: string, entidade_id: string,
 *   payload: Record<string, unknown> | null, txid: string, seq: string, criado_em: Date,
 * }} LinhaDeEvento
 */

/**
 * `chaves` leva só os valores string do payload: o payload já não tem dado
 * pessoal, e o contrato promete `Record<string, string>`.
 *
 * @param {LinhaDeEvento} linha
 * @returns {import('#core/types/module.js').EventoCRM & { txid: string, seq: string }}
 */
export function paraEventoCRM(linha) {
  const chaves = Object.fromEntries(
    Object.entries(linha.payload ?? {}).filter(([, valor]) => typeof valor === 'string'),
  );

  return {
    id: linha.id,
    tenantId: linha.tenant_id,
    tipo: linha.tipo,
    entidade: {
      tipo: ENTIDADE_DO_EVENTO_CRM[linha.entidade] ?? linha.entidade,
      id: linha.entidade_id,
    },
    chaves,
    criadoEm: new Date(linha.criado_em).toISOString(),
    txid: linha.txid,
    seq: linha.seq,
  };
}
