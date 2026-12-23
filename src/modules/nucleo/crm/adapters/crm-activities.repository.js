/**
 * @file ADAPTER: `crm_activity` (M6). Toda operação exige o lead fora da lixeira (lead na
 * lixeira = não existe, M5): sem linha, o service responde 404. Concluir uma atividade leva
 * `leads.ultima_interacao_em` pra data da conclusão, na mesma transação — nunca pra trás
 * (`GREATEST`).
 */
import { Prisma } from '@prisma/client';

import { getTenantClient } from '#core/db/tenantClient.js';

const FIRST_RESULT_INDEX = 0;

/**
 * ADAPTER: `crm_activity` (M6). Toda operação exige o lead fora da lixeira
 * (lead na lixeira = não existe, M5): sem linha, o service responde 404.
 *
 * Concluir uma atividade leva `leads.ultima_interacao_em` pra data da
 * conclusão, na mesma transação — nunca pra trás (`GREATEST`).
 *
 * @typedef {{
 *   id: string, lead_id: string, tipo: string, titulo: string, notas: string | null,
 *   agendada_para: Date | null, concluida_em: Date | null, autor_id: string | null,
 *   autor_nome: string | null, autor_papel: string | null, created_at: Date, updated_at: Date,
 *   origem: string | null,
 * }} AtividadeLinha
 */

// `origem` (0222) é lida pelo JSON da linha: num banco ainda sem a coluna vem NULL, e a lista
// continua abrindo entre a subida do código e a migration.
const COLUNAS = Prisma.sql`
  a.id, a.lead_id, a.tipo, a.titulo, a.notas, a.agendada_para, a.concluida_em,
  a.autor_id, u.nome AS autor_nome, u.role AS autor_papel, a.created_at, a.updated_at,
  to_jsonb(a) ->> 'origem' AS origem
`;

/** Campos editáveis → coluna (texto fixo; nunca chave vinda do cliente). */
const COLUNAS_EDITAVEIS = Object.freeze({
  tipo: 'tipo',
  titulo: 'titulo',
  notas: 'notas',
  agendadaPara: 'agendada_para',
  concluidaEm: 'concluida_em',
});

/**
 * @param {Prisma.TransactionClient} tx
 * @param {string} tenantId
 * @param {string} leadId
 */
async function leadDisponivel(tx, tenantId, leadId) {
  const [lead] = await tx.$queryRaw`
    SELECT
      id
    FROM
      modulo_crm.leads
    WHERE
      id = ${leadId}::uuid
      AND tenant_id = ${tenantId}::uuid
      AND deleted_at IS NULL
  `;

  return Boolean(lead);
}

/**
 * @param {Prisma.TransactionClient} tx
 * @param {string} tenantId
 * @param {string} leadId
 * @param {Date} concluidaEm
 */
function registrarInteracao(tx, tenantId, leadId, concluidaEm) {
  return tx.$executeRaw`
    UPDATE modulo_crm.leads
    SET
      ultima_interacao_em = GREATEST(COALESCE(ultima_interacao_em, ${concluidaEm}), ${concluidaEm})
    WHERE
      id = ${leadId}::uuid
      AND tenant_id = ${tenantId}::uuid
  `;
}

/**
 * @param {Prisma.TransactionClient} tx
 * @param {string} tenantId
 * @param {string} atividadeId
 * @returns {Promise<AtividadeLinha | undefined>}
 */
function lerAtividade(tx, tenantId, atividadeId) {
  return tx.$queryRaw`
    SELECT
      ${COLUNAS}
    FROM
      modulo_crm.crm_activity a
      LEFT JOIN usuarios u ON u.id = a.autor_id
    WHERE
      a.id = ${atividadeId}::uuid
      AND a.tenant_id = ${tenantId}::uuid
  `.then((rows) => rows[FIRST_RESULT_INDEX]);
}

/**
 * Em aberto primeiro (agendada mais próxima antes), depois as concluídas
 * da mais recente pra mais antiga. `undefined` = lead não existe.
 *
 * @param {string} tenantId
 * @param {string} leadId
 * @returns {Promise<AtividadeLinha[] | undefined>}
 */
export function listarAtividadesDoLead(tenantId, leadId) {
  return getTenantClient(tenantId, async (tx) => {
    if (!(await leadDisponivel(tx, tenantId, leadId))) {
      return undefined;
    }

    return tx.$queryRaw`
      SELECT
        ${COLUNAS}
      FROM
        modulo_crm.crm_activity a
        LEFT JOIN usuarios u ON u.id = a.autor_id
      WHERE
        a.tenant_id = ${tenantId}::uuid
        AND a.lead_id = ${leadId}::uuid
      ORDER BY
        (a.concluida_em IS NOT NULL),
        a.agendada_para ASC NULLS LAST,
        a.concluida_em DESC,
        a.created_at DESC
    `;
  });
}

/**
 * @param {string} tenantId
 * @param {string} leadId
 * @param {string} atividadeId
 * @returns {Promise<AtividadeLinha | undefined>}
 */
export function buscarAtividade(tenantId, leadId, atividadeId) {
  return getTenantClient(tenantId, async (tx) => {
    if (!(await leadDisponivel(tx, tenantId, leadId))) {
      return undefined;
    }

    const atividade = await lerAtividade(tx, tenantId, atividadeId);

    return atividade?.lead_id === leadId ? atividade : undefined;
  });
}

/**
 * @param {string} tenantId
 * @param {string} leadId
 * @param {{ tipo: string, titulo: string, notas?: string | null, agendadaPara?: Date | null, concluidaEm?: Date | null, autorId?: string | null, origem?: string | null }} dados
 * @returns {Promise<AtividadeLinha | undefined>}
 */
export function criarAtividade(tenantId, leadId, dados) {
  return getTenantClient(tenantId, async (tx) => {
    if (!(await leadDisponivel(tx, tenantId, leadId))) {
      return undefined;
    }

    // A coluna só entra no INSERT quando há origem: registrar à mão não depende da 0222.
    const colunaOrigem = dados.origem ? Prisma.sql`, origem` : Prisma.empty;
    const valorOrigem = dados.origem ? Prisma.sql`, ${dados.origem}` : Prisma.empty;

    const [{ id }] = await tx.$queryRaw`
      INSERT INTO
        modulo_crm.crm_activity (
          tenant_id,
          lead_id,
          tipo,
          titulo,
          notas,
          agendada_para,
          concluida_em,
          autor_id ${colunaOrigem}
        )
      VALUES
        (
          ${tenantId}::uuid,
          ${leadId}::uuid,
          ${dados.tipo},
          ${dados.titulo},
          ${dados.notas ?? null},
          ${dados.agendadaPara ?? null},
          ${dados.concluidaEm ?? null},
          ${dados.autorId ?? null}::uuid ${valorOrigem}
        )
      RETURNING
        id
    `;

    if (dados.concluidaEm) {
      await registrarInteracao(tx, tenantId, leadId, dados.concluidaEm);
    }

    return lerAtividade(tx, tenantId, id);
  });
}

/**
 * S1-B10: grava a atividade concluída que carrega `referencia` na última linha
 * das notas, uma vez só. A conferência e a gravação ficam na mesma transação,
 * sob trava por (tenant, pessoa, referência): duas chamadas juntas não
 * duplicam. Já existindo, devolve a que existe (`criada: false`). Gravada, leva
 * `ultima_interacao_em` à conclusão (nunca pra trás), como concluir na tela.
 * `undefined` = pessoa na lixeira ou inexistente.
 *
 * @param {string} tenantId
 * @param {string} leadId
 * @param {{ tipo: string, titulo: string, notas: string, referencia: string, concluidaEm: Date, autorId?: string | null }} dados
 *   `referencia` é a linha final das notas, já com a marca
 * @returns {Promise<{ atividade: AtividadeLinha, criada: boolean } | undefined>}
 */
export function registrarConcluidaUmaVez(tenantId, leadId, dados) {
  return getTenantClient(tenantId, async (tx) => {
    if (!(await leadDisponivel(tx, tenantId, leadId))) {
      return undefined;
    }

    await tx.$executeRaw`
      SELECT
        pg_advisory_xact_lock(hashtextextended (${`${tenantId}:${leadId}:${dados.referencia}`}, 0))
    `;

    const [existente] = await tx.$queryRaw`
      SELECT
        id
      FROM
        modulo_crm.crm_activity
      WHERE
        tenant_id = ${tenantId}::uuid
        AND lead_id = ${leadId}::uuid
        AND tipo = ${dados.tipo}
        AND right(notas, ${dados.referencia.length}::int) = ${dados.referencia}
      ORDER BY
        created_at
      LIMIT
        1
    `;

    if (existente) {
      return { atividade: await lerAtividade(tx, tenantId, existente.id), criada: false };
    }

    const [{ id }] = await tx.$queryRaw`
      INSERT INTO
        modulo_crm.crm_activity (tenant_id, lead_id, tipo, titulo, notas, concluida_em, autor_id)
      VALUES
        (
          ${tenantId}::uuid,
          ${leadId}::uuid,
          ${dados.tipo},
          ${dados.titulo},
          ${dados.notas},
          ${dados.concluidaEm},
          ${dados.autorId ?? null}::uuid
        )
      RETURNING
        id
    `;

    await registrarInteracao(tx, tenantId, leadId, dados.concluidaEm);

    return { atividade: await lerAtividade(tx, tenantId, id), criada: true };
  });
}

/**
 * S2-A05: a tarefa do bot, uma vez por `referencia` (a chave de idempotência da chamada da
 * ferramenta, já com a marca na última linha das notas). Em aberto (sem `concluida_em`) e com o
 * prazo em `agendada_para`; não mexe na última interação da pessoa. Repetir devolve a mesma.
 *
 * @param {string} tenantId
 * @param {string} leadId
 * @param {{ tipo: string, titulo: string, notas: string, referencia: string, agendadaPara: Date | null, autorId?: string | null }} dados
 * @returns {Promise<{ atividade: AtividadeLinha, criada: boolean } | undefined>}
 */
export function registrarAbertaUmaVez(tenantId, leadId, dados) {
  return getTenantClient(tenantId, async (tx) => {
    if (!(await leadDisponivel(tx, tenantId, leadId))) {
      return undefined;
    }

    await tx.$executeRaw`
      SELECT
        pg_advisory_xact_lock(hashtextextended (${`${tenantId}:${leadId}:${dados.referencia}`}, 0))
    `;

    const [existente] = await tx.$queryRaw`
      SELECT
        id
      FROM
        modulo_crm.crm_activity
      WHERE
        tenant_id = ${tenantId}::uuid
        AND lead_id = ${leadId}::uuid
        AND tipo = ${dados.tipo}
        AND right(notas, ${dados.referencia.length}::int) = ${dados.referencia}
      ORDER BY
        created_at
      LIMIT
        1
    `;

    if (existente) {
      return { atividade: await lerAtividade(tx, tenantId, existente.id), criada: false };
    }

    const [{ id }] = await tx.$queryRaw`
      INSERT INTO
        modulo_crm.crm_activity (tenant_id, lead_id, tipo, titulo, notas, agendada_para, autor_id)
      VALUES
        (
          ${tenantId}::uuid,
          ${leadId}::uuid,
          ${dados.tipo},
          ${dados.titulo},
          ${dados.notas},
          ${dados.agendadaPara},
          ${dados.autorId ?? null}::uuid
        )
      RETURNING
        id
    `;

    return { atividade: await lerAtividade(tx, tenantId, id), criada: true };
  });
}

/**
 * Edição parcial (chave omitida não muda; `null` limpa). Se a edição
 * conclui a atividade (estava em aberto e passou a ter `concluidaEm`), a
 * interação do lead é registrada. Reabrir não volta a data do lead.
 *
 * @param {string} tenantId
 * @param {string} leadId
 * @param {string} atividadeId
 * @param {Partial<Record<keyof typeof COLUNAS_EDITAVEIS, unknown>>} dados
 * @returns {Promise<AtividadeLinha | undefined>}
 */
export function atualizarAtividade(tenantId, leadId, atividadeId, dados) {
  const atribuicoes = Object.entries(COLUNAS_EDITAVEIS)
    .filter(([chave]) => dados[chave] !== undefined)
    .map(([chave, coluna]) => Prisma.sql`${Prisma.raw(coluna)} = ${dados[chave]}`);

  atribuicoes.push(Prisma.sql`updated_at = now()`);

  return getTenantClient(tenantId, async (tx) => {
    if (!(await leadDisponivel(tx, tenantId, leadId))) {
      return undefined;
    }

    const [antes] = await tx.$queryRaw`
      SELECT
        concluida_em
      FROM
        modulo_crm.crm_activity
      WHERE
        id = ${atividadeId}::uuid
        AND tenant_id = ${tenantId}::uuid
        AND lead_id = ${leadId}::uuid
      FOR UPDATE
    `;

    if (!antes) {
      return undefined;
    }

    await tx.$executeRaw`
      UPDATE modulo_crm.crm_activity
      SET
        ${Prisma.join(atribuicoes, ', ')}
      WHERE
        id = ${atividadeId}::uuid
        AND tenant_id = ${tenantId}::uuid
    `;

    if (!antes.concluida_em && dados.concluidaEm) {
      await registrarInteracao(tx, tenantId, leadId, /** @type {Date} */ (dados.concluidaEm));
    }

    return lerAtividade(tx, tenantId, atividadeId);
  });
}

/**
 * @param {string} tenantId
 * @param {string} leadId
 * @param {string} atividadeId
 * @returns {Promise<{ id: string } | undefined>}
 */
export function excluirAtividade(tenantId, leadId, atividadeId) {
  return getTenantClient(tenantId, async (tx) => {
    if (!(await leadDisponivel(tx, tenantId, leadId))) {
      return undefined;
    }

    const [removida] = await tx.$queryRaw`
      DELETE FROM modulo_crm.crm_activity
      WHERE
        id = ${atividadeId}::uuid
        AND tenant_id = ${tenantId}::uuid
        AND lead_id = ${leadId}::uuid
      RETURNING
        id
    `;

    return removida;
  });
}
