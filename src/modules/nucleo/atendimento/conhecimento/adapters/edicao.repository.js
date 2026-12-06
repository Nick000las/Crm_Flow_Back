/**
 * @file ADAPTER: edição da FAQ e dos dados fixos (`modulo_atendimento.faq` e `dados_fixos`, migration 0091).
 */
import { getTenantClient } from '#core/db/tenantClient.js';

/**
 * Tudo passa por `getTenantClient` (RLS) e filtra `tenant_id`. Quem chama invalida o cache
 * do contexto depois do commit (ver os services).
 *
 * @typedef {{ id: string, pergunta: string, resposta: string, ativo: boolean }} ItemDaFaq
 * @typedef {{ id: string, rotulo: string, valor: string }} DadoFixo
 */

/**
 * @param {string} tenantId
 * @returns {Promise<ItemDaFaq[]>}  todas, ativas e inativas, na ordem do contexto
 */
export function listarFaq(tenantId) {
  return getTenantClient(
    tenantId,
    async (tx) =>
      /** @type {ItemDaFaq[]} */ (
        await tx.$queryRaw`
          SELECT
            id::text,
            pergunta,
            resposta,
            ativo
          FROM
            modulo_atendimento.faq
          WHERE
            tenant_id = ${tenantId}::uuid
          ORDER BY
            ordem,
            created_at,
            id
        `
      ),
  );
}

/**
 * @param {string} tenantId
 * @param {{ pergunta: string, resposta: string, ativo: boolean }} dados
 * @returns {Promise<ItemDaFaq>}
 */
export function inserirFaq(tenantId, { pergunta, resposta, ativo }) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      INSERT INTO
        modulo_atendimento.faq (tenant_id, pergunta, resposta, ativo, ordem)
      VALUES
        (
          ${tenantId}::uuid,
          ${pergunta},
          ${resposta},
          ${ativo},
          (
            SELECT
              COALESCE(MAX(ordem), 0) + 1
            FROM
              modulo_atendimento.faq
            WHERE
              tenant_id = ${tenantId}::uuid
          )
        )
      RETURNING
        id::text,
        pergunta,
        resposta,
        ativo
    `;

    return /** @type {ItemDaFaq[]} */ (linhas)[0];
  });
}

/**
 * @param {string} tenantId
 * @param {string} id
 * @param {{ pergunta: string, resposta: string, ativo: boolean }} dados
 * @returns {Promise<ItemDaFaq | null>}  null: não existe neste tenant
 */
export function atualizarFaq(tenantId, id, { pergunta, resposta, ativo }) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      UPDATE modulo_atendimento.faq
      SET
        pergunta = ${pergunta},
        resposta = ${resposta},
        ativo = ${ativo}
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${id}::uuid
      RETURNING
        id::text,
        pergunta,
        resposta,
        ativo
    `;

    return /** @type {ItemDaFaq[]} */ (linhas)[0] ?? null;
  });
}

/**
 * @param {string} tenantId
 * @param {string} id
 * @returns {Promise<boolean>}  false: não existe neste tenant
 */
export function excluirFaq(tenantId, id) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      DELETE FROM modulo_atendimento.faq
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${id}::uuid
      RETURNING
        id
    `;

    return /** @type {unknown[]} */ (linhas).length > 0;
  });
}

/**
 * @param {string} tenantId
 * @returns {Promise<DadoFixo[]>}
 */
export function listarDadosFixos(tenantId) {
  return getTenantClient(
    tenantId,
    async (tx) =>
      /** @type {DadoFixo[]} */ (
        await tx.$queryRaw`
          SELECT
            id::text,
            rotulo,
            valor
          FROM
            modulo_atendimento.dados_fixos
          WHERE
            tenant_id = ${tenantId}::uuid
          ORDER BY
            ordem,
            created_at,
            id
        `
      ),
  );
}

/**
 * @param {string} tenantId
 * @param {{ rotulo: string, valor: string }} dados
 * @returns {Promise<DadoFixo>}
 */
export function inserirDadoFixo(tenantId, { rotulo, valor }) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      INSERT INTO
        modulo_atendimento.dados_fixos (tenant_id, rotulo, valor, ordem)
      VALUES
        (
          ${tenantId}::uuid,
          ${rotulo},
          ${valor},
          (
            SELECT
              COALESCE(MAX(ordem), 0) + 1
            FROM
              modulo_atendimento.dados_fixos
            WHERE
              tenant_id = ${tenantId}::uuid
          )
        )
      RETURNING
        id::text,
        rotulo,
        valor
    `;

    return /** @type {DadoFixo[]} */ (linhas)[0];
  });
}

/**
 * @param {string} tenantId
 * @param {string} id
 * @param {{ rotulo: string, valor: string }} dados
 * @returns {Promise<DadoFixo | null>}
 */
export function atualizarDadoFixo(tenantId, id, { rotulo, valor }) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      UPDATE modulo_atendimento.dados_fixos
      SET
        rotulo = ${rotulo},
        valor = ${valor}
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${id}::uuid
      RETURNING
        id::text,
        rotulo,
        valor
    `;

    return /** @type {DadoFixo[]} */ (linhas)[0] ?? null;
  });
}

/**
 * @param {string} tenantId
 * @param {string} id
 * @returns {Promise<boolean>}
 */
export function excluirDadoFixo(tenantId, id) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      DELETE FROM modulo_atendimento.dados_fixos
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${id}::uuid
      RETURNING
        id
    `;

    return /** @type {unknown[]} */ (linhas).length > 0;
  });
}
