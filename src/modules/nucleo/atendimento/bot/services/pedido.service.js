/**
 * @file Pede a rodada do bot (S1-C01) para uma mensagem recebida já gravada: põe o job na fila
 * `atendimento-bot`. Chamado pela entrada depois da gravação (nunca dentro do webhook) e pela
 * transcrição do áudio quando o texto fica pronto (`aposTranscricao`). Também adia a rodada que
 * espera a transcrição de um áudio da mesma rajada (R-27).
 * @layer service
 */
import { featureAtiva } from '#core/tenant/feature-flags.js';
import { enfileirarRodadaDoBot } from '#modules/nucleo/atendimento/adapters/filas.repository.js';
import { esperaParaAgruparMs } from '#modules/nucleo/atendimento/configuracao/services/espera.service.js';
import { ATENDIMENTO_FEATURES } from '#modules/nucleo/atendimento/constants.js';

import { ESPERA_DA_TRANSCRICAO } from '../constants.js';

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

/**
 * Adia a rodada de uma mensagem enquanto a rajada tem áudio sem transcrição (R-27): põe de novo
 * o job da mesma mensagem, `INTERVALO_MS` depois, com o número do adiamento (`jobId` próprio).
 * Não confere a flag (a rodada já conferiu o que precisava). Nunca lança: `false` se a fila
 * recusou, e quem chama responde na hora para a mensagem não ficar sem rodada.
 *
 * @param {{ tenantId: string, mensagemId: string, adiamento: number }} pedido
 * @returns {Promise<boolean>} se o job foi posto na fila
 */
export async function adiarRespostaDoBot({ tenantId, mensagemId, adiamento }) {
  try {
    await enfileirarRodadaDoBot({
      tenantId,
      mensagemId,
      esperaMs: ESPERA_DA_TRANSCRICAO.INTERVALO_MS,
      adiamento,
    });

    return true;
  } catch {
    console.warn(
      `[atendimento] rodada do bot não adiada: mensagem ${mensagemId} (tenant ${tenantId}): fila_indisponivel`,
    );

    return false;
  }
}
