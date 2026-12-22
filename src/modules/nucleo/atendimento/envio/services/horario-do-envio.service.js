/**
 * @file Quando a automação pode mandar mensagem (S3-D01): no horário de atendimento da empresa,
 * no fuso dela. Sem horário cadastrado, a qualquer hora.
 */
import {
  lerFusoDoTenant,
  lerHorarioGravado,
} from '#modules/nucleo/atendimento/conhecimento/adapters/horario.repository.js';
import { TEMPO } from '#modules/nucleo/atendimento/conhecimento/constants.js';
import { montarHorario } from '#modules/nucleo/atendimento/conhecimento/contexto.service.js';
import { haHumanoDisponivel } from '#modules/nucleo/atendimento/conhecimento/horario.js';
import { FUSO_HORARIO_PADRAO } from '#shared/constants/index.js';

/** Horário que nunca abre no próximo ano: tenta de novo depois deste tempo. */
const NOVA_TENTATIVA_MS = TEMPO.MS_POR_DIA;

/**
 * `null` = está aberto; senão, o instante da próxima abertura.
 *
 * @param {string} tenantId
 * @param {Date} [agora]
 * @returns {Promise<Date | null>}
 */
export async function proximaAberturaDoAtendimento(tenantId, agora = new Date()) {
  const [gravado, fuso] = await Promise.all([
    lerHorarioGravado(tenantId),
    lerFusoDoTenant(tenantId),
  ]);
  const horario = montarHorario(gravado, fuso ?? FUSO_HORARIO_PADRAO, agora);
  const { disponivel, proximaAbertura } = haHumanoDisponivel(horario, agora);

  if (disponivel) {
    return null;
  }

  return proximaAbertura
    ? new Date(proximaAbertura)
    : new Date(agora.getTime() + NOVA_TENTATIVA_MS);
}
