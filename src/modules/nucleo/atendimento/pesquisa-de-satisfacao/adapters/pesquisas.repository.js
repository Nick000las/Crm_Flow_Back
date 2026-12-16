/**
 * @file ADAPTER: a pesquisa de satisfação de cada conversa resolvida (S2-F04, migration 0192).
 * Tudo pela RLS do tenant, com `tenant_id` explícito em cada consulta.
 */
import { getTenantClient } from '#core/db/tenantClient.js';

import { SITUACOES_DA_PESQUISA as S } from '../constants.js';

/**
 * @typedef {object} ConversaDaPesquisa
 * @property {string} id
 * @property {string} contatoId
 * @property {string} status
 * @property {Date | null} janelaExpiraEm
 * @property {string | null} pessoaId
 *
 * @typedef {object} PesquisaGravada
 * @property {string} id
 * @property {string} situacao
 * @property {number | null} nota
 * @property {Date | null} enviadaEm
 * @property {Date | null} respondidaEm
 */

/**
 * A conversa e o contato dela; `null` se não existe no tenant.
 *
 * @param {string} tenantId
 * @param {string} conversaId
 * @returns {Promise<ConversaDaPesquisa | null>}
 */
export function lerConversaDaPesquisa(tenantId, conversaId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {ConversaDaPesquisa[]} */ (
      await tx.$queryRaw`
        SELECT
          id::text,
          contato_id::text AS "contatoId",
          status,
          janela_24h_expira_em AS "janelaExpiraEm",
          lead_id::text AS "pessoaId"
        FROM
          modulo_atendimento.conversas
        WHERE
          tenant_id = ${tenantId}::uuid
          AND id = ${conversaId}::uuid
      `
    );

    return linhas[0] ?? null;
  });
}

/**
 * Reserva a pesquisa da conversa (`pendente`), uma vez só: a conversa que já tem pesquisa devolve
 * `null` (o consumidor repetiu o evento). A pesquisa ainda em curso de outra conversa do mesmo
 * contato fecha sem nota, para a resposta casar só com a nova.
 *
 * @param {string} tenantId
 * @param {{ conversaId: string, contatoId: string }} pedido
 * @returns {Promise<string | null>} o id da pesquisa reservada agora
 */
export function reservarPesquisa(tenantId, { conversaId, contatoId }) {
  return getTenantClient(tenantId, async (tx) => {
    const existentes = /** @type {{ id: string }[]} */ (
      await tx.$queryRaw`
        SELECT
          id::text
        FROM
          modulo_atendimento.pesquisas_de_satisfacao
        WHERE
          tenant_id = ${tenantId}::uuid
          AND conversa_id = ${conversaId}::uuid
      `
    );

    if (existentes.length > 0) {
      return null;
    }

    await tx.$executeRaw`
      UPDATE modulo_atendimento.pesquisas_de_satisfacao
      SET
        situacao = ${S.SEM_RESPOSTA},
        fechada_em = CURRENT_TIMESTAMP,
        updated_at = CURRENT_TIMESTAMP
      WHERE
        tenant_id = ${tenantId}::uuid
        AND contato_id = ${contatoId}::uuid
        AND situacao IN (${S.PENDENTE}, ${S.ABERTA})
    `;

    const inseridas = /** @type {{ id: string }[]} */ (
      await tx.$queryRaw`
        INSERT INTO
          modulo_atendimento.pesquisas_de_satisfacao (tenant_id, conversa_id, contato_id, situacao)
        VALUES
          (${tenantId}::uuid, ${conversaId}::uuid, ${contatoId}::uuid, ${S.PENDENTE})
        ON CONFLICT DO NOTHING
        RETURNING
          id::text
      `
    );

    return inseridas[0]?.id ?? null;
  });
}

/**
 * A pergunta saiu: `aberta`, com a mensagem e a hora. Só a `pendente` muda.
 *
 * @param {string} tenantId
 * @param {{ pesquisaId: string, mensagemId: string, enviadaEm: Date }} envio
 * @returns {Promise<boolean>}
 */
export async function marcarEnviada(tenantId, { pesquisaId, mensagemId, enviadaEm }) {
  const alteradas = await getTenantClient(
    tenantId,
    (tx) => tx.$executeRaw`
      UPDATE modulo_atendimento.pesquisas_de_satisfacao
      SET
        situacao = ${S.ABERTA},
        mensagem_id = ${mensagemId}::uuid,
        enviada_em = ${enviadaEm}::timestamptz,
        updated_at = CURRENT_TIMESTAMP
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${pesquisaId}::uuid
        AND situacao = ${S.PENDENTE}
    `,
  );

  return alteradas > 0;
}

/**
 * A pergunta não saiu (janela fechada, opt-out, envio recusado): fecha. Só a `pendente` muda.
 *
 * @param {string} tenantId
 * @param {{ pesquisaId: string, situacao: string }} fechamento
 * @returns {Promise<boolean>}
 */
export async function fecharSemEnvio(tenantId, { pesquisaId, situacao }) {
  const alteradas = await getTenantClient(
    tenantId,
    (tx) => tx.$executeRaw`
      UPDATE modulo_atendimento.pesquisas_de_satisfacao
      SET
        situacao = ${situacao},
        fechada_em = CURRENT_TIMESTAMP,
        updated_at = CURRENT_TIMESTAMP
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${pesquisaId}::uuid
        AND situacao = ${S.PENDENTE}
    `,
  );

  return alteradas > 0;
}

/**
 * A mensagem do cliente diante da pesquisa do contato, numa transação:
 *
 * 1. A mesma mensagem da Meta já respondeu uma pesquisa (entrega repetida): `repetida`.
 * 2. Com nota: grava na pesquisa `aberta` do contato enviada até `prazoMs` antes da mensagem.
 *    Duas respostas ao mesmo tempo disputam a mesma linha (trava da linha): só uma grava; a outra,
 *    ao reler, encontra a nota recém-gravada (até `dobroMs` antes) e sai `repetida`.
 * 3. Sem nota (ou nota fora do prazo): fecha a `aberta` sem nota e devolve `null` (segue o fluxo).
 *
 * @param {string} tenantId
 * @param {{
 *   canalId: string, waId: string, externalId: string, nota: number | null, recebidaEm: Date,
 *   prazoMs: number, dobroMs: number,
 * }} resposta
 * @returns {Promise<'nota' | 'repetida' | null>}
 */
export function responderPesquisaDoContato(tenantId, resposta) {
  const { canalId, waId, externalId, nota, recebidaEm, prazoMs, dobroMs } = resposta;
  const enviadaDesde = new Date(recebidaEm.getTime() - prazoMs);
  const respondidaDesde = new Date(recebidaEm.getTime() - dobroMs);

  return getTenantClient(tenantId, async (tx) => {
    const contatos = /** @type {{ id: string }[]} */ (
      await tx.$queryRaw`
        SELECT
          id::text
        FROM
          modulo_atendimento.contatos_canal
        WHERE
          tenant_id = ${tenantId}::uuid
          AND canal_id = ${canalId}::uuid
          AND identificador_externo = ${waId}
      `
    );
    const contatoId = contatos[0]?.id;

    if (!contatoId) {
      return null;
    }

    const repetidas = /** @type {unknown[]} */ (
      await tx.$queryRaw`
        SELECT
          1
        FROM
          modulo_atendimento.pesquisas_de_satisfacao
        WHERE
          tenant_id = ${tenantId}::uuid
          AND contato_id = ${contatoId}::uuid
          AND resposta_external_id = ${externalId}
      `
    );

    if (repetidas.length > 0) {
      return 'repetida';
    }

    if (nota !== null) {
      const gravadas = await tx.$executeRaw`
        UPDATE modulo_atendimento.pesquisas_de_satisfacao
        SET
          situacao = ${S.RESPONDIDA},
          nota = ${nota}::smallint,
          respondida_em = ${recebidaEm}::timestamptz,
          resposta_external_id = ${externalId},
          fechada_em = CURRENT_TIMESTAMP,
          updated_at = CURRENT_TIMESTAMP
        WHERE
          tenant_id = ${tenantId}::uuid
          AND contato_id = ${contatoId}::uuid
          AND situacao = ${S.ABERTA}
          AND enviada_em >= ${enviadaDesde}::timestamptz
      `;

      if (gravadas > 0) {
        return 'nota';
      }

      const emDobro = /** @type {unknown[]} */ (
        await tx.$queryRaw`
          SELECT
            1
          FROM
            modulo_atendimento.pesquisas_de_satisfacao
          WHERE
            tenant_id = ${tenantId}::uuid
            AND contato_id = ${contatoId}::uuid
            AND situacao = ${S.RESPONDIDA}
            AND respondida_em >= ${respondidaDesde}::timestamptz
        `
      );

      if (emDobro.length > 0) {
        return 'repetida';
      }
    }

    await tx.$executeRaw`
      UPDATE modulo_atendimento.pesquisas_de_satisfacao
      SET
        situacao = ${S.SEM_RESPOSTA},
        fechada_em = CURRENT_TIMESTAMP,
        updated_at = CURRENT_TIMESTAMP
      WHERE
        tenant_id = ${tenantId}::uuid
        AND contato_id = ${contatoId}::uuid
        AND situacao = ${S.ABERTA}
    `;

    return null;
  });
}

/**
 * A pesquisa da conversa, para o painel; `null` se não houve.
 *
 * @param {string} tenantId
 * @param {string} conversaId
 * @returns {Promise<PesquisaGravada | null>}
 */
export function lerPesquisaDaConversa(tenantId, conversaId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {PesquisaGravada[]} */ (
      await tx.$queryRaw`
        SELECT
          id::text,
          situacao,
          nota::int AS nota,
          enviada_em AS "enviadaEm",
          respondida_em AS "respondidaEm"
        FROM
          modulo_atendimento.pesquisas_de_satisfacao
        WHERE
          tenant_id = ${tenantId}::uuid
          AND conversa_id = ${conversaId}::uuid
      `
    );

    return linhas[0] ?? null;
  });
}

/**
 * Contagens das pesquisas enviadas desde `desde`: quantas saíram e quantas notas de cada valor.
 *
 * @param {string} tenantId
 * @param {Date} desde
 * @returns {Promise<{ enviadas: number, porNota: Record<string, number> }>}
 */
export function contarPesquisasDoPeriodo(tenantId, desde) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {{ nota: number | null, quantas: number }[]} */ (
      await tx.$queryRaw`
        SELECT
          nota::int AS nota,
          count(*)::int AS quantas
        FROM
          modulo_atendimento.pesquisas_de_satisfacao
        WHERE
          tenant_id = ${tenantId}::uuid
          AND enviada_em IS NOT NULL
          AND enviada_em >= ${desde}::timestamptz
        GROUP BY
          nota
      `
    );
    /** @type {Record<string, number>} */
    const porNota = {};
    let enviadas = 0;

    for (const { nota, quantas } of linhas) {
      enviadas += quantas;

      if (nota !== null) {
        porNota[String(nota)] = quantas;
      }
    }

    return { enviadas, porNota };
  });
}
