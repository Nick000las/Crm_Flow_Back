/**
 * @file Porta pública do número de teste no WhatsApp (S2-A17) para a entrada do webhook: a
 * mensagem que chega do número de teste do dono é respondida pelo bot, mas não cria pessoa nem
 * negócio no CRM.
 */
import { lerSoONumeroDeTeste } from './adapters/whatsapp-de-teste.repository.js';
import { mesmoNumero } from './whatsapp-de-teste.js';

/**
 * O `waId` é o número de teste cadastrado desta empresa? Nunca lança: falha de leitura conta como
 * "não" (o caminho normal), para o teste não derrubar a entrada de um cliente real.
 *
 * @param {string} tenantId
 * @param {string} waId
 * @returns {Promise<boolean>}
 */
export async function ehWhatsappDeTeste(tenantId, waId) {
  try {
    return mesmoNumero(waId, await lerSoONumeroDeTeste(tenantId));
  } catch {
    return false;
  }
}
