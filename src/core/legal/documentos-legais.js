/**
 * @file Documentos legais versionados (M2 da sprint de negócio): o MASTER publica uma versão
 * com a data de vigência; a versão publicada nunca muda (trigger append-only, migration 0107).
 */
import { createHash } from 'node:crypto';

import { Prisma } from '@prisma/client';

import { getAdminClient } from '#core/db/tenantClient.js';
import { AppError } from '#core/errors/app-error.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

/**
 * Decisões do dono (11/12): o texto (Markdown) mora no banco; a publicação
 * escolhe a vigência, agora ou futura. Vale, de cada tipo, a versão mais
 * recente cuja vigência já chegou. Como a vigência de uma versão nunca é
 * anterior à da versão de antes (conferido aqui), "a mais recente já
 * vigente" é também a de maior número entre as vigentes.
 */

/** A versão vigente de cada tipo, para usar em `FROM (...) v`. */
export const VERSOES_VIGENTES = Prisma.sql`
  SELECT DISTINCT
    ON (tipo) id,
    tipo,
    versao,
    vigente_desde
  FROM
    public.documentos_legais
  WHERE
    vigente_desde <= now()
  ORDER BY
    tipo,
    versao DESC
`;

/** As colunas de uma versão, sem o texto. */
const COLUNAS_METADADOS = Prisma.sql`
  d.id::text,
  d.tipo,
  d.versao,
  d.conteudo_sha256 AS "conteudoSha256",
  d.vigente_desde AS "vigenteDesde",
  d.publicado_por::text AS "publicadoPor",
  d.publicado_por_email AS "publicadoPorEmail",
  d.criado_em AS "criadoEm"
`;

/**
 * Publica a próxima versão do tipo. Sem `vigenteDesde`, vale já. Uma
 * publicação por tipo de cada vez (trava na transação): duas simultâneas
 * recebem versões seguidas. 409 se a vigência for anterior à da última
 * versão do tipo.
 *
 * @param {{ tipo: string, conteudo: string, vigenteDesde?: Date, autorId: string }} documento
 */
export function publicarDocumentoLegal({ tipo, conteudo, vigenteDesde, autorId }) {
  const conteudoSha256 = createHash('sha256').update(conteudo).digest('hex');

  return getAdminClient().$transaction(async (tx) => {
    // `clock_timestamp()`, não `now()`: `now()` é o início da transação, e
    // quem esperou a trava veria a versão publicada enquanto esperava como
    // posterior a si mesma.
    await tx.$executeRaw`
      SELECT
        pg_advisory_xact_lock(hashtextextended (${`documentos_legais:${tipo}`}, 0))
    `;

    const [ultima] = await tx.$queryRaw`
      SELECT
        versao,
        vigente_desde AS "vigenteDesde",
        vigente_desde > COALESCE(${vigenteDesde ?? null}::timestamptz, clock_timestamp()) AS "posterior"
      FROM
        public.documentos_legais
      WHERE
        tipo = ${tipo}
      ORDER BY
        versao DESC
      LIMIT
        1
    `;

    if (ultima?.posterior) {
      throw new AppError({
        statusCode: HTTP_STATUS.CONFLICT,
        code: ERROR_CODES.RESOURCE_CONFLICT,
        message: `A vigência precisa ser igual ou posterior à da versão ${ultima.versao}`,
        details: { versao: ultima.versao, vigenteDesde: ultima.vigenteDesde },
      });
    }

    const [publicado] = await tx.$queryRaw`
      INSERT INTO
        public.documentos_legais AS d (
          tipo,
          versao,
          conteudo,
          conteudo_sha256,
          vigente_desde,
          publicado_por,
          publicado_por_email
        )
      VALUES
        (
          ${tipo},
          ${(ultima?.versao ?? 0) + 1},
          ${conteudo},
          ${conteudoSha256},
          COALESCE(${vigenteDesde ?? null}::timestamptz, clock_timestamp()),
          ${autorId}::uuid,
          (
            SELECT
              email
            FROM
              public.usuarios
            WHERE
              id = ${autorId}::uuid
          )
        )
      RETURNING
        ${COLUNAS_METADADOS}
    `;

    return publicado;
  });
}

/**
 * Todas as versões, sem o texto, com `vigente` (é a que vale hoje no tipo)
 * e `agendada` (vigência ainda não chegou). Do tipo e da versão mais nova
 * para a mais antiga.
 */
export function listarDocumentosLegais() {
  return getAdminClient().$queryRaw`
    SELECT
      ${COLUNAS_METADADOS},
      v.id IS NOT NULL AS vigente,
      d.vigente_desde > now() AS agendada
    FROM
      public.documentos_legais d
      LEFT JOIN (${VERSOES_VIGENTES}) v ON v.id = d.id
    ORDER BY
      d.tipo,
      d.versao DESC
  `;
}

/**
 * Uma versão com o texto. 404 se não existe.
 *
 * @param {string} id
 */
export async function buscarDocumentoLegal(id) {
  const [documento] = await getAdminClient().$queryRaw`
    SELECT
      ${COLUNAS_METADADOS},
      d.conteudo,
      v.id IS NOT NULL AS vigente
    FROM
      public.documentos_legais d
      LEFT JOIN (${VERSOES_VIGENTES}) v ON v.id = d.id
    WHERE
      d.id = ${id}::uuid
  `;

  if (!documento) {
    throw new AppError({
      statusCode: HTTP_STATUS.NOT_FOUND,
      code: ERROR_CODES.RESOURCE_NOT_FOUND,
      message: 'Documento legal não encontrado',
    });
  }

  return documento;
}

/**
 * Versões publicadas com vigência futura: o front avisa antes da data.
 *
 * @returns {Promise<Array<{ documentoId: string, tipo: string, versao: number,
 *   vigenteDesde: Date }>>}
 */
export function listarDocumentosAgendados() {
  return getAdminClient().$queryRaw`
    SELECT
      id::text AS "documentoId",
      tipo,
      versao,
      vigente_desde AS "vigenteDesde"
    FROM
      public.documentos_legais
    WHERE
      vigente_desde > now()
    ORDER BY
      vigente_desde,
      tipo
  `;
}
