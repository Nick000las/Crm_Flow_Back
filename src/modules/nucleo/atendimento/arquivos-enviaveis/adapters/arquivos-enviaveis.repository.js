/**
 * @file ADAPTER: a biblioteca de arquivos enviáveis (`arquivos_enviaveis`, migration 0164) e a
 * auditoria dela (`arquivos_enviaveis_auditoria`, 0165). Tudo por `getTenantClient` (RLS) e com
 * `tenant_id` explícito. O limite de quantidade e de espaço é conferido na MESMA transação do
 * INSERT, sob um lock por tenant, para dois envios simultâneos não passarem do teto.
 * @layer repository
 */
import { Prisma } from '@prisma/client';

import { getTenantClient } from '#core/db/tenantClient.js';

import {
  ACOES_DA_BIBLIOTECA,
  ESTADOS_DO_ARQUIVO_ENVIAVEL,
  MOTIVOS_DA_BIBLIOTECA,
} from '../constants.js';

/**
 * @typedef {{
 *   id: string, arquivoId: string, nome: string, quandoEnviar: string, tipo: string, mime: string,
 *   tamanhoBytes: number, tags: string[], estado: string, criadoPor: string | null,
 *   arquivadoEm: Date | null, criadoEm: Date, atualizadoEm: Date,
 * }} ArquivoEnviavel
 */

const COLUNAS = Prisma.sql`
  id::text AS id,
  arquivo_id::text AS "arquivoId",
  nome,
  quando_enviar AS "quandoEnviar",
  tipo,
  mime,
  tamanho_bytes AS "tamanhoBytes",
  tags,
  estado,
  criado_por::text AS "criadoPor",
  arquivado_em AS "arquivadoEm",
  created_at AS "criadoEm",
  updated_at AS "atualizadoEm"
`;

/**
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @param {{ tenantId: string, arquivoEnviavelId: string, nome: string, acao: string,
 *   usuarioId: string | null }} auditoria
 */
function auditar(tx, { tenantId, arquivoEnviavelId, nome, acao, usuarioId }) {
  return tx.$executeRaw`
    INSERT INTO
      modulo_atendimento.arquivos_enviaveis_auditoria (tenant_id, arquivo_enviavel_id, nome, acao, usuario_id)
    VALUES
      (${tenantId}::uuid, ${arquivoEnviavelId}::uuid, ${nome}, ${acao}, ${usuarioId}::uuid)
  `;
}

/**
 * Quantos arquivos e quantos bytes a biblioteca ocupa (arquivados também: o armazenamento é o
 * mesmo até remover).
 *
 * @param {string} tenantId
 * @returns {Promise<{ total: number, ativos: number, bytes: number }>}
 */
export function medirBiblioteca(tenantId) {
  return getTenantClient(tenantId, async (tx) => {
    const [linha] = /** @type {{ total: number, ativos: number, bytes: number }[]} */ (
      await tx.$queryRaw`
        SELECT
          count(*)::int AS total,
          count(*) FILTER (
            WHERE
              estado = 'ativo'
          )::int AS ativos,
          COALESCE(sum(tamanho_bytes), 0)::float8 AS bytes
        FROM
          modulo_atendimento.arquivos_enviaveis
        WHERE
          tenant_id = ${tenantId}::uuid
      `
    );

    return linha;
  });
}

/**
 * @param {string} tenantId
 * @param {string} hash
 * @returns {Promise<string | null>}  o id do item com o mesmo conteúdo
 */
export function buscarIdPorHash(tenantId, hash) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {{ id: string }[]} */ (
      await tx.$queryRaw`
        SELECT
          id::text AS id
        FROM
          modulo_atendimento.arquivos_enviaveis
        WHERE
          tenant_id = ${tenantId}::uuid
          AND hash_sha256 = ${hash}
      `
    );

    return linhas[0]?.id ?? null;
  });
}

/**
 * Insere o item (ativo) e audita `enviado`, depois de conferir os limites sob lock. Devolve o
 * item ou o motivo da recusa (nada é gravado).
 *
 * @param {string} tenantId
 * @param {{ arquivoId: string, nome: string, quandoEnviar: string, tipo: string, mime: string,
 *   tamanhoBytes: number, hash: string, tags: string[], criadoPor: string | null }} dados
 * @param {{ arquivos: number, espacoBytes: number }} limites
 * @returns {Promise<{ item: ArquivoEnviavel } | { motivo: string, existenteId?: string }>}
 */
export function inserirArquivoEnviavel(tenantId, dados, limites) {
  return getTenantClient(tenantId, async (tx) => {
    // Um lock por tenant até o fim da transação: a conferência e o INSERT não se atropelam.
    await tx.$executeRaw`
      SELECT
        pg_advisory_xact_lock(hashtextextended (${`arquivos_enviaveis:${tenantId}`}, 0))
    `;

    const [uso] = /** @type {{ total: number, bytes: number }[]} */ (
      await tx.$queryRaw`
        SELECT
          count(*)::int AS total,
          COALESCE(sum(tamanho_bytes), 0)::float8 AS bytes
        FROM
          modulo_atendimento.arquivos_enviaveis
        WHERE
          tenant_id = ${tenantId}::uuid
      `
    );

    if (uso.total >= limites.arquivos) {
      return { motivo: MOTIVOS_DA_BIBLIOTECA.LIMITE_DE_ARQUIVOS };
    }

    if (uso.bytes + dados.tamanhoBytes > limites.espacoBytes) {
      return { motivo: MOTIVOS_DA_BIBLIOTECA.LIMITE_DE_ESPACO };
    }

    const linhas = /** @type {ArquivoEnviavel[]} */ (
      await tx.$queryRaw`
        INSERT INTO
          modulo_atendimento.arquivos_enviaveis (
            tenant_id,
            arquivo_id,
            nome,
            quando_enviar,
            tipo,
            mime,
            tamanho_bytes,
            hash_sha256,
            tags,
            criado_por
          )
        VALUES
          (
            ${tenantId}::uuid,
            ${dados.arquivoId}::uuid,
            ${dados.nome},
            ${dados.quandoEnviar},
            ${dados.tipo},
            ${dados.mime},
            ${dados.tamanhoBytes}::int,
            ${dados.hash},
            ${dados.tags}::TEXT[],
            ${dados.criadoPor}::uuid
          )
        ON CONFLICT (tenant_id, hash_sha256) DO NOTHING
        RETURNING
          ${COLUNAS}
      `
    );

    if (!linhas[0]) {
      return { motivo: MOTIVOS_DA_BIBLIOTECA.DUPLICADO };
    }

    await auditar(tx, {
      tenantId,
      arquivoEnviavelId: linhas[0].id,
      nome: linhas[0].nome,
      acao: ACOES_DA_BIBLIOTECA.ENVIADO,
      usuarioId: dados.criadoPor,
    });

    return { item: linhas[0] };
  });
}

/**
 * @param {string} tenantId
 * @param {{ estado?: string | null }} [filtro]
 * @returns {Promise<ArquivoEnviavel[]>}
 */
export function listarArquivosEnviaveis(tenantId, { estado = null } = {}) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        ${COLUNAS}
      FROM
        modulo_atendimento.arquivos_enviaveis
      WHERE
        tenant_id = ${tenantId}::uuid
        AND (
          ${estado}::text IS NULL
          OR estado = ${estado}
        )
      ORDER BY
        created_at DESC,
        id
    `,
  );
}

/**
 * Os ativos que o modelo enxerga, do mais antigo para o mais novo (ordem estável entre rodadas).
 *
 * @param {string} tenantId
 * @param {number} limite
 * @returns {Promise<ArquivoEnviavel[]>}
 */
export function listarAtivosParaOPrompt(tenantId, limite) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        ${COLUNAS}
      FROM
        modulo_atendimento.arquivos_enviaveis
      WHERE
        tenant_id = ${tenantId}::uuid
        AND estado = 'ativo'
      ORDER BY
        -- Os anexados a itens ativos do catálogo (S2-AJ02) entram primeiro: a lista do prompt é
        -- curta e o bot precisa poder enviar a foto do item que está explicando.
        (
          EXISTS (
            SELECT
              1
            FROM
              modulo_crm.catalogo_item ci
            WHERE
              ci.tenant_id = modulo_atendimento.arquivos_enviaveis.tenant_id
              AND ci.ativo
              AND modulo_atendimento.arquivos_enviaveis.id = ANY (ci.midias)
          )
        ) DESC,
        created_at ASC,
        id
      LIMIT
        ${limite}::int
    `,
  );
}

/**
 * @param {string} tenantId
 * @param {string} id
 * @returns {Promise<ArquivoEnviavel | null>}
 */
export function buscarArquivoEnviavel(tenantId, id) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {ArquivoEnviavel[]} */ (
      await tx.$queryRaw`
        SELECT
          ${COLUNAS}
        FROM
          modulo_atendimento.arquivos_enviaveis
        WHERE
          tenant_id = ${tenantId}::uuid
          AND id = ${id}::uuid
      `
    );

    return linhas[0] ?? null;
  });
}

/**
 * Os itens (de qualquer estado) pelos ids, para o resumo de quem aprova a sugestão do bot.
 *
 * @param {string} tenantId
 * @param {string[]} ids
 * @returns {Promise<{ id: string, nome: string, estado: string }[]>}
 */
export function buscarArquivosEnviaveisPorIds(tenantId, ids) {
  if (ids.length === 0) {
    return Promise.resolve([]);
  }

  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        id::text AS id,
        nome,
        estado
      FROM
        modulo_atendimento.arquivos_enviaveis
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ANY (${ids}::UUID[])
    `,
  );
}

/**
 * Edita nome, "quando enviar", tags e/ou estado. Audita `editado` (campos de texto), `arquivado`
 * ou `reativado`. `null`: o item não existe no tenant.
 *
 * @param {string} tenantId
 * @param {string} id
 * @param {{ nome?: string, quandoEnviar?: string, tags?: string[], estado?: string }} mudancas
 * @param {string | null} usuarioId
 * @returns {Promise<ArquivoEnviavel | null>}
 */
export function atualizarArquivoEnviavel(tenantId, id, mudancas, usuarioId) {
  return getTenantClient(tenantId, async (tx) => {
    const [atual] = /** @type {ArquivoEnviavel[]} */ (
      await tx.$queryRaw`
        SELECT
          ${COLUNAS}
        FROM
          modulo_atendimento.arquivos_enviaveis
        WHERE
          tenant_id = ${tenantId}::uuid
          AND id = ${id}::uuid
        FOR UPDATE
      `
    );

    if (!atual) {
      return null;
    }

    const nome = mudancas.nome ?? atual.nome;
    const quando = mudancas.quandoEnviar ?? atual.quandoEnviar;
    const tags = mudancas.tags ?? atual.tags;
    const estado = mudancas.estado ?? atual.estado;
    const textoMudou =
      nome !== atual.nome ||
      quando !== atual.quandoEnviar ||
      tags.join('\u0000') !== atual.tags.join('\u0000');
    const estadoMudou = estado !== atual.estado;
    const arquivando = estado === ESTADOS_DO_ARQUIVO_ENVIAVEL.ARQUIVADO;

    const [novo] = /** @type {ArquivoEnviavel[]} */ (
      await tx.$queryRaw`
        UPDATE modulo_atendimento.arquivos_enviaveis
        SET
          nome = ${nome},
          quando_enviar = ${quando},
          tags = ${tags}::TEXT[],
          estado = ${estado},
          arquivado_em = CASE
            WHEN ${arquivando}::boolean THEN COALESCE(arquivado_em, CURRENT_TIMESTAMP)
            ELSE NULL
          END
        WHERE
          tenant_id = ${tenantId}::uuid
          AND id = ${id}::uuid
        RETURNING
          ${COLUNAS}
      `
    );

    if (textoMudou) {
      await auditar(tx, {
        tenantId,
        arquivoEnviavelId: id,
        nome,
        acao: ACOES_DA_BIBLIOTECA.EDITADO,
        usuarioId,
      });
    }

    if (estadoMudou) {
      await auditar(tx, {
        tenantId,
        arquivoEnviavelId: id,
        nome,
        acao: arquivando ? ACOES_DA_BIBLIOTECA.ARQUIVADO : ACOES_DA_BIBLIOTECA.REATIVADO,
        usuarioId,
      });
    }

    return novo;
  });
}

/**
 * Remove o item e audita `removido`. Devolve o item e quantas mensagens usaram o arquivo (o
 * service só apaga os bytes no C5 se nenhuma usou). `null`: não existe no tenant.
 *
 * @param {string} tenantId
 * @param {string} id
 * @param {string | null} usuarioId
 * @returns {Promise<{ item: ArquivoEnviavel, mensagens: number } | null>}
 */
export function removerArquivoEnviavel(tenantId, id, usuarioId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {ArquivoEnviavel[]} */ (
      await tx.$queryRaw`
        DELETE FROM modulo_atendimento.arquivos_enviaveis
        WHERE
          tenant_id = ${tenantId}::uuid
          AND id = ${id}::uuid
        RETURNING
          ${COLUNAS}
      `
    );

    if (!linhas[0]) {
      return null;
    }

    const [{ total }] = /** @type {{ total: number }[]} */ (
      await tx.$queryRaw`
        SELECT
          count(*)::int AS total
        FROM
          modulo_atendimento.mensagens
        WHERE
          tenant_id = ${tenantId}::uuid
          AND arquivo_id = ${linhas[0].arquivoId}::uuid
      `
    );

    await auditar(tx, {
      tenantId,
      arquivoEnviavelId: id,
      nome: linhas[0].nome,
      acao: ACOES_DA_BIBLIOTECA.REMOVIDO,
      usuarioId,
    });

    return { item: linhas[0], mensagens: total };
  });
}

/**
 * A trilha de um item (ou de todos), do mais novo para o mais antigo.
 *
 * @param {string} tenantId
 * @param {{ arquivoEnviavelId?: string | null, limite?: number }} [filtro]
 * @returns {Promise<{ id: string, arquivoEnviavelId: string, nome: string, acao: string,
 *   usuarioId: string | null, criadoEm: Date }[]>}
 */
export function listarAuditoriaDaBiblioteca(
  tenantId,
  { arquivoEnviavelId = null, limite = 50 } = {},
) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        id::text AS id,
        arquivo_enviavel_id::text AS "arquivoEnviavelId",
        nome,
        acao,
        usuario_id::text AS "usuarioId",
        created_at AS "criadoEm"
      FROM
        modulo_atendimento.arquivos_enviaveis_auditoria
      WHERE
        tenant_id = ${tenantId}::uuid
        AND (
          ${arquivoEnviavelId}::uuid IS NULL
          OR arquivo_enviavel_id = ${arquivoEnviavelId}::uuid
        )
      ORDER BY
        created_at DESC,
        id
      LIMIT
        ${limite}::int
    `,
  );
}
