/**
 * @file ADAPTER: a situação da conversa (S2-G05, INB-15): resolver à mão (com o mesmo
 * `conversa.resolvida` da inatividade), marcar como pendente ou adiar, e a varredura que devolve
 * a conversa adiada na data. Tudo numa transação com a linha travada (`FOR UPDATE`), então duas
 * ações ao mesmo tempo ficam em ordem.
 * @layer repository
 */
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { STATUS_DA_CONVERSA } from '#modules/nucleo/atendimento/constants.js';
import { publicarEventos } from '#modules/nucleo/atendimento/eventos/adapters/eventos.repository.js';
import { ORIGENS_DO_EVENTO } from '#modules/nucleo/atendimento/eventos/constants.js';
import { eventoConversaResolvida } from '#modules/nucleo/atendimento/eventos/payloads.js';
import { FUSO_HORARIO_PADRAO } from '#shared/constants/index.js';

import { SITUACOES_DA_CONVERSA } from '../situacao.constants.js';

/**
 * @typedef {{ alterou: boolean, status: string, situacao: string, adiadaAte: Date | null }} EstadoDaSituacao
 */

/**
 * Lê a conversa com a linha travada. `null` se não existe no tenant.
 *
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @param {string} tenantId
 * @param {string} conversaId
 */
async function travarConversa(tx, tenantId, conversaId) {
  const [linha] = /** @type {{ status: string, situacao: string, adiadaAte: Date | null }[]} */ (
    await tx.$queryRaw`
      SELECT
        status,
        situacao,
        adiada_ate AS "adiadaAte"
      FROM
        modulo_atendimento.conversas
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${conversaId}::uuid
      FOR UPDATE
    `
  );

  return linha ?? null;
}

/**
 * Resolve a conversa à mão. Grava o mesmo `conversa.resolvida` do C1 que a inatividade grava, com
 * origem `pessoa`: o consumidor da pesquisa de satisfação e o resumo da conversa leem esse evento.
 * Já resolvida: nada muda e nada é publicado de novo. `null` se a conversa não existe no tenant.
 *
 * @param {string} tenantId
 * @param {string} conversaId
 * @returns {Promise<EstadoDaSituacao | null>}
 */
export function resolverConversaManual(tenantId, conversaId) {
  return getTenantClient(tenantId, async (tx) => {
    const atual = await travarConversa(tx, tenantId, conversaId);

    if (!atual) {
      return null;
    }

    if (atual.status === STATUS_DA_CONVERSA.RESOLVIDA) {
      return { alterou: false, status: atual.status, situacao: atual.situacao, adiadaAte: null };
    }

    await tx.$executeRaw`
      UPDATE modulo_atendimento.conversas
      SET
        status = ${STATUS_DA_CONVERSA.RESOLVIDA},
        situacao = ${SITUACOES_DA_CONVERSA.NENHUMA},
        adiada_ate = NULL
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${conversaId}::uuid
    `;

    await publicarEventos(tx, tenantId, [
      eventoConversaResolvida({ conversaId, origem: ORIGENS_DO_EVENTO.PESSOA }),
    ]);

    return {
      alterou: true,
      status: STATUS_DA_CONVERSA.RESOLVIDA,
      situacao: SITUACOES_DA_CONVERSA.NENHUMA,
      adiadaAte: null,
    };
  });
}

/**
 * Grava a situação (pendente, adiada ou nenhuma). Resolvida: não muda e devolve o estado com
 * `status` resolvida, para quem chama recusar. `null` se a conversa não existe no tenant.
 *
 * @param {string} tenantId
 * @param {string} conversaId
 * @param {{ situacao: string, adiadaAte: Date | null }} mudanca
 * @returns {Promise<EstadoDaSituacao | null>}
 */
export function gravarSituacao(tenantId, conversaId, { situacao, adiadaAte }) {
  return getTenantClient(tenantId, async (tx) => {
    const atual = await travarConversa(tx, tenantId, conversaId);

    if (!atual) {
      return null;
    }

    if (atual.status === STATUS_DA_CONVERSA.RESOLVIDA) {
      return { alterou: false, status: atual.status, situacao: atual.situacao, adiadaAte: null };
    }

    const mesmoAdiamento =
      situacao !== SITUACOES_DA_CONVERSA.ADIADA ||
      atual.adiadaAte?.getTime() === adiadaAte?.getTime();
    const alterou = atual.situacao !== situacao || !mesmoAdiamento;

    if (alterou) {
      await tx.$executeRaw`
        UPDATE modulo_atendimento.conversas
        SET
          situacao = ${situacao},
          adiada_ate = ${adiadaAte}::timestamptz
        WHERE
          tenant_id = ${tenantId}::uuid
          AND id = ${conversaId}::uuid
      `;
    }

    return { alterou, status: atual.status, situacao, adiadaAte };
  });
}

/**
 * Varredura do worker: devolve ao foco as conversas adiadas cuja data chegou (`situacao` volta a
 * `nenhuma`), no máximo `limite` por vez, as mais antigas primeiro. As linhas travadas com
 * `SKIP LOCKED` não se repetem entre instâncias, e uma segunda varredura não acha nada: cada
 * adiamento devolve uma vez. Devolve o que mudou, com o responsável e a data do adiamento.
 *
 * @param {string} tenantId
 * @param {number} limite
 * @returns {Promise<{ conversaId: string, status: string, responsavelId: string | null, adiadaAte: Date }[]>}
 */
export function devolverAdiadasVencidasDoTenant(tenantId, limite) {
  return getTenantClient(
    tenantId,
    async (tx) =>
      tx.$queryRaw`
        WITH
          vencidas AS (
            SELECT
              id,
              adiada_ate
            FROM
              modulo_atendimento.conversas
            WHERE
              tenant_id = ${tenantId}::uuid
              AND situacao = ${SITUACOES_DA_CONVERSA.ADIADA}
              AND adiada_ate <= CURRENT_TIMESTAMP
            ORDER BY
              adiada_ate,
              id
            LIMIT
              ${limite}::int
            FOR UPDATE
              SKIP LOCKED
          )
        UPDATE modulo_atendimento.conversas v
        SET
          situacao = ${SITUACOES_DA_CONVERSA.NENHUMA},
          adiada_ate = NULL
        FROM
          vencidas
        WHERE
          v.tenant_id = ${tenantId}::uuid
          AND v.id = vencidas.id
          AND v.situacao = ${SITUACOES_DA_CONVERSA.ADIADA}
        RETURNING
          v.id::text AS "conversaId",
          v.status,
          v.usuario_atribuido_id::text AS "responsavelId",
          vencidas.adiada_ate AS "adiadaAte"
      `,
  );
}

/**
 * Fuso do tenant (os atalhos "amanhã" e "próxima semana" caem às 09:00 dele).
 *
 * @param {string} tenantId
 * @returns {Promise<string>}
 */
export async function buscarFusoDoTenant(tenantId) {
  const tenant = await getAdminClient().tenant.findUnique({
    where: { id: tenantId },
    select: { fusoHorario: true },
  });

  return tenant?.fusoHorario ?? FUSO_HORARIO_PADRAO;
}
