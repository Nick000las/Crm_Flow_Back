/**
 * @file Repositório de metadados de arquivos privados por tenant.
 */
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { ROLES } from '#shared/constants/index.js';

import { ALERTA_DE_COTA, ESTADOS_DO_ARQUIVO } from './constants.js';

/**
 * REPOSITORY: `arquivos`, `armazenamento_uso` e `armazenamento_alerta`
 * (migration 0054).
 *
 * - O que tem tenant passa por `getTenantClient` (RLS) e filtra `tenant_id`.
 * - O total da plataforma, o resumo do MASTER, o reprocessamento das
 *   exclusões pendentes e o alerta cruzam tenants: usam o cliente admin.
 *
 * `bigint` sai como texto (`::text`) e vira número aqui: o teto da cota cabe
 * folgado num `Number`.
 *
 * @typedef {{
 *   id: string, tenantId: string, modulo: string, mime: string, tamanhoBytes: number,
 *   chave: string, estado: string, motivo: string | null, exclusaoPendente: boolean,
 *   retencaoAte: Date | null,
 * }} ArquivoSalvo
 */

const admin = () => getAdminClient();

/**
 * @param {Record<string, unknown>} linha
 * @returns {ArquivoSalvo}
 */
function paraArquivo(linha) {
  return {
    id: /** @type {string} */ (linha.id),
    tenantId: /** @type {string} */ (linha.tenant_id),
    modulo: /** @type {string} */ (linha.modulo),
    mime: /** @type {string} */ (linha.mime),
    tamanhoBytes: Number(linha.tamanho_bytes),
    chave: /** @type {string} */ (linha.chave),
    estado: /** @type {string} */ (linha.estado),
    motivo: /** @type {string | null} */ (linha.motivo),
    exclusaoPendente: Boolean(linha.exclusao_pendente),
    retencaoAte: linha.retencao_ate
      ? new Date(/** @type {string | Date} */ (linha.retencao_ate))
      : null,
  };
}

/**
 * Grava o arquivo e, se disponível, soma o uso do tenant na mesma transação.
 *
 * @param {{
 *   id: string, tenantId: string, modulo: string, mime: string, tamanhoBytes: number,
 *   chave: string, estado: string, motivo: string | null, retencaoDias: number | null,
 * }} arquivo
 */
export function inserirArquivo(arquivo) {
  const { id, tenantId, modulo, mime, tamanhoBytes, chave, estado, motivo, retencaoDias } = arquivo;

  return getTenantClient(tenantId, async (tx) => {
    await tx.$executeRaw`
      INSERT INTO
        public.arquivos (id, tenant_id, modulo, mime, tamanho_bytes, chave, estado, motivo, retencao_ate)
      VALUES
        (
          ${id}::uuid,
          ${tenantId}::uuid,
          ${modulo},
          ${mime},
          ${tamanhoBytes}::bigint,
          ${chave},
          ${estado},
          ${motivo},
          CASE
            WHEN ${retencaoDias}::int IS NULL THEN NULL
            ELSE CURRENT_TIMESTAMP + make_interval(days => ${retencaoDias}::int)
          END
        )
    `;

    if (estado === ESTADOS_DO_ARQUIVO.DISPONIVEL) {
      await tx.$executeRaw`
        INSERT INTO
          public.armazenamento_uso (tenant_id, bytes, arquivos)
        VALUES
          (${tenantId}::uuid, ${tamanhoBytes}::bigint, 1)
        ON CONFLICT (tenant_id) DO UPDATE
        SET
          bytes = public.armazenamento_uso.bytes + EXCLUDED.bytes,
          arquivos = public.armazenamento_uso.arquivos + 1,
          atualizado_em = CURRENT_TIMESTAMP
      `;
    }
  });
}

/**
 * O arquivo do tenant, em qualquer estado; `null` se não existe (ou é de
 * outro tenant: a RLS esconde).
 *
 * @param {string} tenantId
 * @param {string} arquivoId
 * @returns {Promise<ArquivoSalvo | null>}
 */
export async function buscarArquivo(tenantId, arquivoId) {
  const linhas = await getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        id::text,
        tenant_id::text,
        modulo,
        mime,
        tamanho_bytes::text,
        chave,
        estado,
        motivo,
        exclusao_pendente,
        retencao_ate
      FROM
        public.arquivos
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${arquivoId}::uuid
    `,
  );

  return linhas.length > 0 ? paraArquivo(linhas[0]) : null;
}

/**
 * Marca `excluido` (uma vez só: a linha já excluída não muda) e, se estava
 * disponível, desconta o uso do tenant na mesma transação.
 *
 * @param {string} tenantId
 * @param {string} arquivoId
 * @param {{ pendente: boolean }} opcoes  `true`: o provedor não apagou ainda
 * @returns {Promise<boolean>} `true` se esta chamada marcou
 */
export function marcarExcluido(tenantId, arquivoId, { pendente }) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      WITH
        antes AS (
          SELECT
            id,
            estado
          FROM
            public.arquivos
          WHERE
            tenant_id = ${tenantId}::uuid
            AND id = ${arquivoId}::uuid
            AND estado <> ${ESTADOS_DO_ARQUIVO.EXCLUIDO}
          FOR UPDATE
        )
      UPDATE public.arquivos a
      SET
        estado = ${ESTADOS_DO_ARQUIVO.EXCLUIDO},
        excluido_em = CURRENT_TIMESTAMP,
        exclusao_pendente = ${pendente}
      FROM
        antes
      WHERE
        a.id = antes.id
        AND a.tenant_id = ${tenantId}::uuid
      RETURNING
        antes.estado AS estado_anterior,
        a.tamanho_bytes::text
    `;

    if (linhas.length === 0) {
      return false;
    }

    if (linhas[0].estado_anterior === ESTADOS_DO_ARQUIVO.DISPONIVEL) {
      await tx.$executeRaw`
        UPDATE public.armazenamento_uso
        SET
          bytes = GREATEST(bytes - ${linhas[0].tamanho_bytes}::bigint, 0),
          arquivos = GREATEST(arquivos - 1, 0),
          atualizado_em = CURRENT_TIMESTAMP
        WHERE
          tenant_id = ${tenantId}::uuid
      `;
    }

    return true;
  });
}

/**
 * Ids dos arquivos não excluídos do tenant (opcionalmente de um módulo), em
 * páginas por id.
 *
 * @param {{ tenantId: string, modulo?: string, depoisDe: string | null, limite: number }} consulta
 * @returns {Promise<string[]>}
 */
export async function listarIdsAtivos({ tenantId, modulo, depoisDe, limite }) {
  const linhas = await getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        id::text
      FROM
        public.arquivos
      WHERE
        tenant_id = ${tenantId}::uuid
        AND estado <> ${ESTADOS_DO_ARQUIVO.EXCLUIDO}
        AND (
          ${modulo ?? null}::varchar IS NULL
          OR modulo = ${modulo ?? null}::varchar
        )
        AND (
          ${depoisDe}::uuid IS NULL
          OR id > ${depoisDe}::uuid
        )
      ORDER BY
        id
      LIMIT
        ${limite}
    `,
  );

  return linhas.map((linha) => /** @type {string} */ (linha.id));
}

/**
 * Exclusões que o provedor ainda não confirmou, de todos os tenants.
 *
 * @param {number} limite
 * @returns {Promise<{ id: string, tenantId: string, chave: string }[]>}
 */
export async function listarExclusoesPendentes(limite) {
  const linhas = await admin().$queryRaw`
    SELECT
      id::text,
      tenant_id::text,
      chave
    FROM
      public.arquivos
    WHERE
      exclusao_pendente
    ORDER BY
      excluido_em
    LIMIT
      ${limite}
  `;

  return linhas.map((linha) => ({ id: linha.id, tenantId: linha.tenant_id, chave: linha.chave }));
}

/**
 * Exclusões que o provedor ainda não confirmou, de um tenant (exclusão da
 * empresa, B8).
 *
 * @param {string} tenantId
 * @param {number} limite
 * @returns {Promise<{ id: string, tenantId: string, chave: string }[]>}
 */
export async function listarExclusoesPendentesDoTenant(tenantId, limite) {
  const linhas = await getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        id::text,
        tenant_id::text,
        chave
      FROM
        public.arquivos
      WHERE
        tenant_id = ${tenantId}::uuid
        AND exclusao_pendente
      ORDER BY
        excluido_em,
        id
      LIMIT
        ${limite}
    `,
  );

  return linhas.map((linha) => ({ id: linha.id, tenantId: linha.tenant_id, chave: linha.chave }));
}

/**
 * Quantos objetos do tenant ainda podem estar no provedor: os disponíveis e
 * as exclusões que o provedor não confirmou.
 *
 * @param {string} tenantId
 * @returns {Promise<number>}
 */
export async function contarObjetosNoProvedor(tenantId) {
  const linhas = await getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        count(*)::int AS total
      FROM
        public.arquivos
      WHERE
        tenant_id = ${tenantId}::uuid
        AND (
          estado = ${ESTADOS_DO_ARQUIVO.DISPONIVEL}
          OR exclusao_pendente
        )
    `,
  );

  return Number(linhas[0].total);
}

/**
 * @param {string} tenantId
 * @param {string} arquivoId
 */
export function concluirExclusao(tenantId, arquivoId) {
  return admin().$executeRaw`
    UPDATE public.arquivos
    SET
      exclusao_pendente = FALSE
    WHERE
      tenant_id = ${tenantId}::uuid
      AND id = ${arquivoId}::uuid
      AND exclusao_pendente
  `;
}

/**
 * Uso total da plataforma, em bytes.
 *
 * @returns {Promise<number>}
 */
export async function totalUsado() {
  const linhas = await admin().$queryRaw`
    SELECT
      COALESCE(SUM(bytes), 0)::text AS total
    FROM
      public.armazenamento_uso
  `;

  return Number(linhas[0].total);
}

/**
 * Uso por tenant com algo guardado, do maior para o menor.
 *
 * @returns {Promise<{ tenantId: string, nome: string, bytes: number, arquivos: number }[]>}
 */
export async function usoPorTenant() {
  const linhas = await admin().$queryRaw`
    SELECT
      u.tenant_id::text,
      t.nome,
      u.bytes::text,
      u.arquivos
    FROM
      public.armazenamento_uso u
      JOIN tenants t ON t.id = u.tenant_id
    WHERE
      u.bytes > 0
      OR u.arquivos > 0
    ORDER BY
      u.bytes DESC,
      t.nome,
      u.tenant_id
  `;

  return linhas.map((linha) => ({
    tenantId: linha.tenant_id,
    nome: linha.nome,
    bytes: Number(linha.bytes),
    arquivos: Number(linha.arquivos),
  }));
}

/**
 * Reserva o envio do alerta de um nível: só passa se não houve envio dele
 * hoje (no fuso da plataforma). Atômico: entre instâncias, só uma ganha.
 *
 * @param {number} nivel
 * @param {Date | undefined} agora
 * @returns {Promise<boolean>}
 */
export async function reservarAlerta(nivel, agora) {
  const momento = agora ?? null;
  const linhas = await admin().$queryRaw`
    INSERT INTO
      public.armazenamento_alerta (nivel, ultimo_envio_em)
    VALUES
      (${nivel}::smallint, COALESCE(${momento}::timestamptz, CURRENT_TIMESTAMP))
    ON CONFLICT (nivel) DO UPDATE
    SET
      ultimo_envio_em = EXCLUDED.ultimo_envio_em
    WHERE
      (public.armazenamento_alerta.ultimo_envio_em AT TIME ZONE ${ALERTA_DE_COTA.FUSO_DO_DIA})::date < (EXCLUDED.ultimo_envio_em AT TIME ZONE ${ALERTA_DE_COTA.FUSO_DO_DIA})::date
    RETURNING
      1 AS reservado
  `;

  return linhas.length > 0;
}

/**
 * E-mails dos MASTER ativos (equipe da plataforma).
 *
 * @returns {Promise<string[]>}
 */
export async function emailsDosMasterAtivos() {
  const usuarios = await admin().usuario.findMany({
    where: { role: ROLES.MASTER, ativo: true },
    select: { email: true },
  });

  return usuarios.map((usuario) => usuario.email);
}
