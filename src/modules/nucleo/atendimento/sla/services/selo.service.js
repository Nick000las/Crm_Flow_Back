/**
 * @file Leitura do prazo de primeira resposta (S3-C04) para o inbox. Fica fora do
 * `sla.service.js` de propósito: o inbox não pode puxar o roteamento (ciclo de importação com o
 * catálogo de ferramentas do bot).
 * @layer service
 */
import {
  lerFusoDoTenant,
  lerHorarioGravado,
} from '#modules/nucleo/atendimento/conhecimento/adapters/horario.repository.js';
import { montarHorario } from '#modules/nucleo/atendimento/conhecimento/contexto.service.js';
import { FUSO_HORARIO_PADRAO } from '#shared/constants/index.js';

import { lerConfigDoSla, listarEsperasDasConversas } from '../adapters/sla.repository.js';
import { CONFIG_PADRAO_DO_SLA } from '../constants.js';
import { contaNoPrazo, prazosDaEspera } from '../regras.js';

const PREFIXO_DO_LOG = '[atendimento]';

/** @param {string} tenantId */
export const configDoTenant = async (tenantId) => ({
  ...CONFIG_PADRAO_DO_SLA,
  ...(await lerConfigDoSla(tenantId)),
});

/**
 * @param {string} tenantId
 * @param {Date} agora
 */
export async function horarioDoTenant(tenantId, agora) {
  const [gravado, fuso] = await Promise.all([
    lerHorarioGravado(tenantId),
    lerFusoDoTenant(tenantId),
  ]);

  return montarHorario(gravado, fuso ?? FUSO_HORARIO_PADRAO, agora);
}

/**
 * O prazo de cada conversa que espera a primeira resposta (selo do inbox). Desligado, ou com
 * erro na leitura: mapa vazio (o inbox nunca falha por causa do selo).
 *
 * @param {string} tenantId
 * @param {string[]} conversaIds
 * @param {Date} [agora]
 * @returns {Promise<Map<string, { desde: string, pertoEm: string | null, prazoEm: string }>>}
 */
export async function slaDasConversas(tenantId, conversaIds, agora = new Date()) {
  const porConversa = new Map();

  if (conversaIds.length === 0) {
    return porConversa;
  }

  try {
    const config = await configDoTenant(tenantId);

    if (!config.prazoMinutos) {
      return porConversa;
    }

    const [esperas, horario] = await Promise.all([
      listarEsperasDasConversas(tenantId, conversaIds),
      horarioDoTenant(tenantId, agora),
    ]);

    for (const espera of esperas.filter((item) => contaNoPrazo(item, config))) {
      const { pertoEm, prazoEm } = prazosDaEspera(horario, espera.desde, config.prazoMinutos);

      if (prazoEm) {
        porConversa.set(espera.conversaId, {
          desde: espera.desde.toISOString(),
          pertoEm: pertoEm?.toISOString() ?? null,
          prazoEm: prazoEm.toISOString(),
        });
      }
    }
  } catch {
    console.warn(`${PREFIXO_DO_LOG} prazo de resposta não lido (tenant ${tenantId})`);
  }

  return porConversa;
}
