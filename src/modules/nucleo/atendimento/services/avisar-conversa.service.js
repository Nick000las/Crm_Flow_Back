/**
 * @file Aviso da conversa (C12) para os serviços que gravam (entrada, envio, transcrição): chama
 * `avisarConversa` depois da gravação e não deixa falha do aviso chegar a quem gravou.
 * @layer service
 */
import { avisarConversa } from '../inbox/tempo-real.publico.js';

/**
 * Chama `avisarConversa` (C12) com o tipo e os ids de uma gravação que já foi
 * feita. Nunca lança: a gravação de quem chamou não depende do aviso.
 *
 * @param {string} tenantId
 * @param {string} conversaId
 * @param {string} tipo  um de `TIPOS_DE_AVISO`
 * @param {{ mensagemId?: string, rascunhoId?: string, codigo?: string, responsavelAnteriorId?: string }} [extras]
 * @returns {Promise<void>}
 */
export async function avisarSemFalhar(tenantId, conversaId, tipo, extras) {
  try {
    await avisarConversa(tenantId, conversaId, tipo, extras);
  } catch {
    console.error(
      `[atendimento] aviso não entregue: conversa ${conversaId} (tenant ${tenantId}): falha inesperada`,
    );
  }
}
