/**
 * @file Pede a rodada do bot (S1-C01) para uma mensagem recebida já gravada: põe o job na fila
 * `atendimento-bot`. Chamado pela entrada depois da gravação, nunca dentro do webhook.
 * @layer service
 */
import { featureAtiva } from '#core/tenant/feature-flags.js';
import { enfileirarRodadaDoBot } from '#modules/nucleo/atendimento/adapters/filas.repository.js';
import { ATENDIMENTO_FEATURES } from '#modules/nucleo/atendimento/constants.js';

/**
 * Com `atendimento.ia` desligada, nem enfileira. As outras regras (bot ligado, modo,
 * humano na conversa, janela) são conferidas no job, com o estado do momento. Nunca lança:
 * fila fora do ar só vai ao log (a mensagem já está no inbox para um humano responder).
 *
 * @param {{ tenantId: string, mensagemId: string }} pedido
 * @returns {Promise<boolean>} se o job foi posto na fila
 */
export async function pedirRespostaDoBot({ tenantId, mensagemId }) {
  try {
    if (!(await featureAtiva(tenantId, ATENDIMENTO_FEATURES.IA))) {
      return false;
    }

    await enfileirarRodadaDoBot({ tenantId, mensagemId });

    return true;
  } catch {
    console.warn(
      `[atendimento] rodada do bot fora da fila: mensagem ${mensagemId} (tenant ${tenantId}): fila_indisponivel`,
    );

    return false;
  }
}
