/**
 * @file Pede a rodada do bot (S1-C01) para uma mensagem recebida já gravada: põe o job na fila
 * `atendimento-bot`. Chamado pela entrada depois da gravação (nunca dentro do webhook) e pela
 * transcrição do áudio quando o texto fica pronto (`aposTranscricao`).
 * @layer service
 */
import { featureAtiva } from '#core/tenant/feature-flags.js';
import { enfileirarRodadaDoBot } from '#modules/nucleo/atendimento/adapters/filas.repository.js';
import { esperaParaAgruparMs } from '#modules/nucleo/atendimento/configuracao/services/espera.service.js';
import { ATENDIMENTO_FEATURES } from '#modules/nucleo/atendimento/constants.js';

/**
 * Com `atendimento.ia` desligada, nem enfileira. As outras regras (bot ligado, modo,
 * humano na conversa, janela) são conferidas no job, com o estado do momento. O job espera o
 * tempo que o dono configurou para juntar as mensagens picadas (S1-C02; padrão 8 s). Nunca
 * lança: fila fora do ar só vai ao log (a mensagem já está no inbox para um humano responder).
 *
 * @param {{ tenantId: string, mensagemId: string, aposTranscricao?: boolean }} pedido
 * @returns {Promise<boolean>} se o job foi posto na fila
 */
export async function pedirRespostaDoBot({ tenantId, mensagemId, aposTranscricao }) {
  try {
    if (!(await featureAtiva(tenantId, ATENDIMENTO_FEATURES.IA))) {
      return false;
    }

    const esperaMs = await esperaParaAgruparMs(tenantId);

    await enfileirarRodadaDoBot({
      tenantId,
      mensagemId,
      esperaMs,
      ...(aposTranscricao ? { aposTranscricao } : {}),
    });

    return true;
  } catch {
    console.warn(
      `[atendimento] rodada do bot fora da fila: mensagem ${mensagemId} (tenant ${tenantId}): fila_indisponivel`,
    );

    return false;
  }
}
