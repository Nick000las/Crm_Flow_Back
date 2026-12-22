/**
 * @file ADAPTER: o link público de autoagendamento e as reservas feitas por ele (S3-B01,
 * migration 0208). A rota pública não sabe o tenant: só `tenantDoTokenDoLink` usa o cliente
 * admin, procura apenas pelo hash do token e devolve apenas o `tenant_id` (o mesmo desenho do
 * link de formulário do CRM). Todo o resto roda em `getTenantClient` (RLS) e ainda filtra
 * `tenant_id`.
 */
import { Prisma } from '@prisma/client';

import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { TENANT_STATUS } from '#shared/constants/index.js';

import { ESTADOS_DA_RESERVA } from '../constants.js';

const PRIMEIRA = 0;

/** @template T @param {T[]} linhas @returns {T | undefined} */
const primeiro = (linhas) => linhas[PRIMEIRA];

/** Tenant que não abre página pública: suspenso ou cancelado. */
const STATUS_SEM_PAGINA = [TENANT_STATUS.SUSPENSO, TENANT_STATUS.CANCELADO];

/**
 * @typedef {import('@prisma/client').Prisma.TransactionClient} Tx
 *
 * @typedef {object} LinkRow
 * @property {string} id
 * @property {'empresa' | 'unidade' | 'profissional'} escopo
 * @property {string | null} recurso_id
 * @property {string | null} recurso_nome
 * @property {string | null} recurso_tipo
 * @property {boolean | null} recurso_ativo
 * @property {Buffer} token_cifrado
 * @property {boolean} ligado
 * @property {Date | null} revogado_em
 * @property {Date} created_at
 * @property {Date} updated_at
 */

/** Colunas de `LinkRow`. Texto fixo deste arquivo: único motivo pra `Prisma.raw`. */
const COLUNAS_DO_LINK = Prisma.raw(`
  k.id::text,
  k.escopo,
  k.recurso_id::text,
  r.nome AS recurso_nome,
  r.tipo AS recurso_tipo,
  r.ativo AS recurso_ativo,
  k.token_cifrado,
  k.ligado,
  k.revogado_em,
  k.created_at,
  k.updated_at
`);

const DO_LINK = Prisma.sql`
  modulo_agenda.link_de_agendamento k
  LEFT JOIN modulo_agenda.recurso r ON r.tenant_id = k.tenant_id
  AND r.id = k.recurso_id
`;

/**
 * O tenant do token (só o id), se o tenant pode abrir página pública. Nada além do hash entra.
 *
 * @param {Buffer} tokenHash
 * @returns {Promise<string | null>}
 */
export async function tenantDoTokenDoLink(tokenHash) {
  const [linha] = await getAdminClient().$queryRaw`
    SELECT
      k.tenant_id::text AS tenant_id
    FROM
      modulo_agenda.link_de_agendamento k
      JOIN tenants t ON t.id = k.tenant_id
    WHERE
      k.token_hash = ${tokenHash}
      AND t.status <> ALL (${STATUS_SEM_PAGINA}::TEXT[])
  `;

  return linha?.tenant_id ?? null;
}

/**
 * O nome da empresa, para o título da página (`public.tenants`, fora do RLS, com o id explícito).
 *
 * @param {string} tenantId
 * @returns {Promise<string | null>}
 */
export async function nomeDaEmpresa(tenantId) {
  const tenant = await getAdminClient().tenant.findUnique({
    where: { id: tenantId },
    select: { nome: true },
  });

  return tenant?.nome ?? null;
}

/**
 * @param {string} tenantId
 * @param {Buffer} tokenHash
 * @returns {Promise<LinkRow | undefined>}
 */
export function buscarLinkPeloHash(tenantId, tokenHash) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      SELECT
        ${COLUNAS_DO_LINK}
      FROM
        ${DO_LINK}
      WHERE
        k.tenant_id = ${tenantId}::uuid
        AND k.token_hash = ${tokenHash}
    `.then(primeiro),
  );
}

/**
 * Os links vigentes (não revogados) do tenant, para a tela do dono.
 *
 * @param {string} tenantId
 * @returns {Promise<LinkRow[]>}
 */
export function listarLinksVigentes(tenantId) {
  return getTenantClient(
    tenantId,
    (tx) =>
      tx.$queryRaw`
        SELECT
          ${COLUNAS_DO_LINK}
        FROM
          ${DO_LINK}
        WHERE
          k.tenant_id = ${tenantId}::uuid
          AND k.revogado_em IS NULL
        ORDER BY
          (k.escopo <> 'empresa'),
          lower(r.nome),
          k.created_at,
          k.id
      `,
  );
}

/**
 * @param {string} tenantId
 * @param {string} linkId
 * @returns {Promise<LinkRow | undefined>}
 */
export function buscarLink(tenantId, linkId) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      SELECT
        ${COLUNAS_DO_LINK}
      FROM
        ${DO_LINK}
      WHERE
        k.tenant_id = ${tenantId}::uuid
        AND k.id = ${linkId}::uuid
    `.then(primeiro),
  );
}

/**
 * Liga o link vigente do escopo, criando-o se não houver (o token novo só é gravado quando o
 * link nasce). Dois pedidos ao mesmo tempo dão um link só (índice único parcial).
 *
 * @param {string} tenantId
 * @param {{ escopo: string, recursoId: string | null, tokenHash: Buffer, tokenCifrado: Buffer,
 *   usuarioId: string | null }} dados
 * @returns {Promise<{ id: string, criado: boolean }>}
 */
export function ligarOuCriarLink(tenantId, dados) {
  return getTenantClient(tenantId, async (tx) => {
    const [linha] = await tx.$queryRaw`
      INSERT INTO
        modulo_agenda.link_de_agendamento (tenant_id, escopo, recurso_id, token_hash, token_cifrado, ligado, criado_por_id)
      VALUES
        (
          ${tenantId}::uuid,
          ${dados.escopo},
          ${dados.recursoId}::uuid,
          ${dados.tokenHash},
          ${dados.tokenCifrado},
          TRUE,
          ${dados.usuarioId}::uuid
        )
      ON CONFLICT (
        tenant_id,
        escopo,
        COALESCE(recurso_id, '00000000-0000-0000-0000-000000000000'::uuid)
      )
      WHERE
        revogado_em IS NULL DO UPDATE
      SET
        ligado = TRUE,
        updated_at = CURRENT_TIMESTAMP
      RETURNING
        id::text,
        (xmax = 0) AS criado
    `;

    return { id: linha.id, criado: linha.criado };
  });
}

/**
 * Liga ou desliga um link vigente (o endereço continua o mesmo).
 *
 * @param {string} tenantId
 * @param {string} linkId
 * @param {boolean} ligado
 * @returns {Promise<boolean>} se havia um link vigente com esse id
 */
export function mudarLigado(tenantId, linkId, ligado) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      UPDATE modulo_agenda.link_de_agendamento
      SET
        ligado = ${ligado},
        updated_at = CURRENT_TIMESTAMP
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${linkId}::uuid
        AND revogado_em IS NULL
      RETURNING
        id
    `;

    return linhas.length > 0;
  });
}

/**
 * Revoga para sempre: o token deixa de abrir a página e o próximo link do escopo é outro.
 *
 * @param {string} tenantId
 * @param {string} linkId
 * @param {string | null} usuarioId
 * @returns {Promise<boolean>} se havia um link vigente com esse id
 */
export function revogarLinkVigente(tenantId, linkId, usuarioId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      UPDATE modulo_agenda.link_de_agendamento
      SET
        ligado = FALSE,
        revogado_em = CURRENT_TIMESTAMP,
        revogado_por_id = ${usuarioId}::uuid,
        updated_at = CURRENT_TIMESTAMP
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${linkId}::uuid
        AND revogado_em IS NULL
      RETURNING
        id
    `;

    return linhas.length > 0;
  });
}

/**
 * Prende uma vaga do limite por telefone, sob uma trava por pessoa: conta as reservas futuras
 * ativas feitas pela página para a pessoa, mais as vagas em andamento, e só grava a nova se
 * ainda couber. Duas reservas da mesma pessoa ao mesmo tempo passam uma de cada vez.
 *
 * @param {string} tenantId
 * @param {{ linkId: string, pessoaId: string, avisoVersao: number, limite: number,
 *   vagaSegundos: number }} dados
 * @returns {Promise<string | null>} o id da vaga, ou `null` se o limite já foi atingido
 */
export function prenderVaga(tenantId, dados) {
  const chave = `agenda.link.pessoa:${tenantId}:${dados.pessoaId}`;

  return getTenantClient(tenantId, async (tx) => {
    await tx.$executeRaw`
      SELECT
        pg_advisory_xact_lock(hashtextextended (${chave}, 0))
    `;

    const [{ ocupadas }] = await tx.$queryRaw`
      SELECT
        count(*)::int AS ocupadas
      FROM
        modulo_agenda.reserva_pelo_link p
        LEFT JOIN modulo_agenda.reserva r ON r.tenant_id = p.tenant_id
        AND r.id = p.reserva_id
      WHERE
        p.tenant_id = ${tenantId}::uuid
        AND p.pessoa_id = ${dados.pessoaId}::uuid
        AND (
          (
            p.reserva_id IS NULL
            AND p.created_at > CURRENT_TIMESTAMP - make_interval(secs => ${dados.vagaSegundos}::int)
          )
          OR (
            r.estado = ${ESTADOS_DA_RESERVA.CONFIRMADA}
            AND r.inicio > CURRENT_TIMESTAMP
          )
          OR (
            r.estado = ${ESTADOS_DA_RESERVA.PENDENTE}
            AND r.expira_em > CURRENT_TIMESTAMP
            AND r.inicio > CURRENT_TIMESTAMP
          )
        )
    `;

    if (ocupadas >= dados.limite) {
      return null;
    }

    const [vaga] = await tx.$queryRaw`
      INSERT INTO
        modulo_agenda.reserva_pelo_link (tenant_id, link_id, pessoa_id, aviso_versao, aceite_em)
      VALUES
        (
          ${tenantId}::uuid,
          ${dados.linkId}::uuid,
          ${dados.pessoaId}::uuid,
          ${dados.avisoVersao}::smallint,
          CURRENT_TIMESTAMP
        )
      RETURNING
        id::text
    `;

    return vaga.id;
  });
}

/**
 * A vaga passa a apontar a reserva gravada (o aceite fica ligado a ela).
 *
 * @param {string} tenantId
 * @param {string} vagaId
 * @param {string} reservaId
 */
export function ligarVagaAReserva(tenantId, vagaId, reservaId) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$executeRaw`
      UPDATE modulo_agenda.reserva_pelo_link
      SET
        reserva_id = ${reservaId}::uuid
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${vagaId}::uuid
        AND reserva_id IS NULL
    `,
  );
}

/**
 * Solta a vaga de uma reserva que não chegou a ser gravada (horário tomado, erro).
 *
 * @param {string} tenantId
 * @param {string} vagaId
 */
export function soltarVaga(tenantId, vagaId) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$executeRaw`
      DELETE FROM modulo_agenda.reserva_pelo_link
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${vagaId}::uuid
        AND reserva_id IS NULL
    `,
  );
}
