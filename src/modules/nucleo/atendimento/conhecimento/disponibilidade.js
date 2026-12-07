/**
 * @file Porta do S1-G05 para o orquestrador: há humano agora, no horário da empresa?
 * @layer service
 */
import { obterContextoDoNegocio } from './contexto.service.js';
import { haHumanoDisponivel as calcular } from './horario.js';

/**
 * Lê o horário do contexto do negócio (em cache, no fuso da empresa) e aplica `horario.js`.
 * Sem horário cadastrado, ou com a flag `atendimento.ia` desligada (contexto vazio): `true`,
 * sem promessa de retorno. Só lança se o banco cair com o cache vazio (como o contexto).
 *
 * @param {{ tenantId: string, agora?: Date }} entrada
 * @returns {Promise<{ disponivel: boolean, proximaAbertura: string | null }>}
 */
export async function haHumanoDisponivel({ tenantId, agora = new Date() }) {
  const contexto = await obterContextoDoNegocio(tenantId);

  return calcular(contexto.horario, agora);
}
