/**
 * @file ADAPTER: importação de página por URL (S2-C02): o documento de origem `url` em
 * `documentos_conhecimento` e o registro de tentativas em `importacoes_url_conhecimento`
 * (migration 0162). Tudo por `getTenantClient` (RLS) com `tenant_id` explícito. Nada loga o
 * texto da página.
 */
import { Prisma } from '@prisma/client';

import { getTenantClient } from '#core/db/tenantClient.js';

import { LIMITES_DA_IMPORTACAO, RESULTADOS_DA_IMPORTACAO } from '../importacao-url/constants.js';

/**
 * @typedef {import('./documentos.repository.js').DocumentoSalvo} DocumentoSalvo
 * @typedef {{ id: string, hash: string, estado: string, arquivoId: string | null }} DocumentoDaUrl
 */

const MS_POR_SEGUNDO = 1_000;
const SEGUNDOS_EM_ANDAMENTO = LIMITES_DA_IMPORTACAO.EM_ANDAMENTO_VALIDO_MS / MS_POR_SEGUNDO;
const SEGUNDOS_DA_JANELA = LIMITES_DA_IMPORTACAO.JANELA_MS / MS_POR_SEGUNDO;

const COLUNAS_DO_DOCUMENTO = Prisma.sql`
  id::text AS id,
  nome,
  tipo,
  tamanho_bytes AS "tamanhoBytes",
  estado,
  motivo_erro AS "motivoErro",
  versao,
  paginas,
  total_trechos AS "totalTrechos",
  total_tokens AS "totalTokens",
  arquivo_id::text AS "arquivoId",
  created_at AS "criadoEm",
  updated_at AS "atualizadoEm",
  processado_em AS "processadoEm",
  origem,
  url,
  url_canonica AS "urlCanonica",
  importado_em AS "importadoEm"
`;

/**
 * O documento que já veio dessa URL (a chave da reimportação).
 *
 * @param {string} tenantId
 * @param {string} url
 * @returns {Promise<DocumentoDaUrl | null>}
 */
export function buscarDocumentoPorUrl(tenantId, url) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {DocumentoDaUrl[]} */ (
      await tx.$queryRaw`
        SELECT
          id::text AS id,
          hash_sha256 AS hash,
          estado,
          arquivo_id::text AS "arquivoId"
        FROM
          modulo_atendimento.documentos_conhecimento
        WHERE
          tenant_id = ${tenantId}::uuid
          AND url = ${url}
      `
    );

    return linhas[0] ?? null;
  });
}

/**
 * @param {string} tenantId
 * @returns {Promise<number>}
 */
export function contarPaginasImportadas(tenantId) {
  return getTenantClient(tenantId, async (tx) => {
    const [{ total }] = /** @type {{ total: number }[]} */ (
      await tx.$queryRaw`
        SELECT
          count(*)::int AS total
        FROM
          modulo_atendimento.documentos_conhecimento
        WHERE
          tenant_id = ${tenantId}::uuid
          AND origem = 'url'
      `
    );

    return total;
  });
}

/**
 * Reserva a vez do tenant: numa transação com trava por tenant (`pg_advisory_xact_lock`, para
 * dois pedidos simultâneos não passarem juntos), recusa se já há uma importação em andamento
 * (recente) ou se as da última hora (menos as recusadas) chegaram ao teto; senão registra a
 * tentativa como `em_andamento`.
 *
 * @param {string} tenantId
 * @param {{ usuarioId: string | null, url: string }} pedido
 * @returns {Promise<{ importacaoId: string } | { recusa: 'em_andamento' | 'limite_por_hora' }>}
 */
export function reservarImportacao(tenantId, { usuarioId, url }) {
  return getTenantClient(tenantId, async (tx) => {
    await tx.$executeRaw`
      SELECT
        pg_advisory_xact_lock(hashtext (${`importacao-url:${tenantId}`}))
    `;

    const [contagem] = /** @type {{ emAndamento: number, naHora: number }[]} */ (
      await tx.$queryRaw`
        SELECT
          count(*) FILTER (
            WHERE
              resultado = ${RESULTADOS_DA_IMPORTACAO.EM_ANDAMENTO}
              AND created_at > now() - make_interval(secs => ${SEGUNDOS_EM_ANDAMENTO}::float8)
          )::int AS "emAndamento",
          count(*) FILTER (
            WHERE
              resultado <> ${RESULTADOS_DA_IMPORTACAO.RECUSADA}
          )::int AS "naHora"
        FROM
          modulo_atendimento.importacoes_url_conhecimento
        WHERE
          tenant_id = ${tenantId}::uuid
          AND created_at > now() - make_interval(secs => ${SEGUNDOS_DA_JANELA}::float8)
      `
    );

    if (contagem.emAndamento > 0) {
      return { recusa: /** @type {const} */ ('em_andamento') };
    }

    if (contagem.naHora >= LIMITES_DA_IMPORTACAO.IMPORTACOES_POR_HORA) {
      return { recusa: /** @type {const} */ ('limite_por_hora') };
    }

    const [linha] = /** @type {{ id: string }[]} */ (
      await tx.$queryRaw`
        INSERT INTO
          modulo_atendimento.importacoes_url_conhecimento (tenant_id, usuario_id, url)
        VALUES
          (${tenantId}::uuid, ${usuarioId}::uuid, ${url})
        RETURNING
          id::text AS id
      `
    );

    return { importacaoId: linha.id };
  });
}

/**
 * Fecha a tentativa.
 *
 * @param {string} tenantId
 * @param {string} importacaoId
 * @param {{ resultado: string, motivo?: string | null, documentoId?: string | null }} desfecho
 */
export function concluirImportacao(
  tenantId,
  importacaoId,
  { resultado, motivo = null, documentoId = null },
) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$executeRaw`
      UPDATE modulo_atendimento.importacoes_url_conhecimento
      SET
        resultado = ${resultado},
        motivo = ${motivo},
        documento_id = ${documentoId}::uuid,
        concluido_em = CURRENT_TIMESTAMP
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${importacaoId}::uuid
    `,
  );
}

/**
 * Insere o documento importado em `enviado`, versão 1. Mesma URL ou mesmo conteúdo no tenant
 * (corrida): não insere e devolve `null`.
 *
 * @param {string} tenantId
 * @param {{ nome: string, tamanhoBytes: number, hash: string, arquivoId: string, url: string,
 *   urlCanonica: string | null, enviadoPor: string | null }} dados
 * @returns {Promise<DocumentoSalvo | null>}
 */
export function inserirDocumentoDeUrl(tenantId, dados) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {DocumentoSalvo[]} */ (
      await tx.$queryRaw`
        INSERT INTO
          modulo_atendimento.documentos_conhecimento (
            tenant_id,
            nome,
            tipo,
            tamanho_bytes,
            hash_sha256,
            arquivo_id,
            enviado_por,
            origem,
            url,
            url_canonica,
            importado_em
          )
        VALUES
          (
            ${tenantId}::uuid,
            ${dados.nome},
            'txt',
            ${dados.tamanhoBytes}::int,
            ${dados.hash},
            ${dados.arquivoId}::uuid,
            ${dados.enviadoPor}::uuid,
            'url',
            ${dados.url},
            ${dados.urlCanonica},
            CURRENT_TIMESTAMP
          )
        ON CONFLICT DO NOTHING
        RETURNING
          ${COLUNAS_DO_DOCUMENTO}
      `
    );

    return linhas[0] ?? null;
  });
}

/**
 * Reimportação com conteúdo novo: troca o original e os dados da página no MESMO documento,
 * sobe a versão e volta a `enviado` (os trechos antigos seguem respondendo até o job novo
 * gravar; o job troca todos de uma vez, então não duplica). Devolve também o original antigo
 * para o service excluir do C5.
 *
 * @param {string} tenantId
 * @param {string} id
 * @param {{ nome: string, tamanhoBytes: number, hash: string, arquivoId: string,
 *   urlCanonica: string | null }} dados
 * @returns {Promise<{ documento: DocumentoSalvo, arquivoAntigo: string | null } | null>}
 */
export function substituirConteudoDaPagina(tenantId, id, dados) {
  return getTenantClient(tenantId, async (tx) => {
    const [antigo] = /** @type {{ arquivoId: string | null }[]} */ (
      await tx.$queryRaw`
        SELECT
          arquivo_id::text AS "arquivoId"
        FROM
          modulo_atendimento.documentos_conhecimento
        WHERE
          tenant_id = ${tenantId}::uuid
          AND id = ${id}::uuid
          AND origem = 'url'
        FOR UPDATE
      `
    );

    if (!antigo) {
      return null;
    }

    const [documento] = /** @type {DocumentoSalvo[]} */ (
      await tx.$queryRaw`
        UPDATE modulo_atendimento.documentos_conhecimento
        SET
          nome = ${dados.nome},
          tamanho_bytes = ${dados.tamanhoBytes}::int,
          hash_sha256 = ${dados.hash},
          arquivo_id = ${dados.arquivoId}::uuid,
          url_canonica = ${dados.urlCanonica},
          importado_em = CURRENT_TIMESTAMP,
          versao = versao + 1,
          estado = 'enviado',
          motivo_erro = NULL
        WHERE
          tenant_id = ${tenantId}::uuid
          AND id = ${id}::uuid
        RETURNING
          ${COLUNAS_DO_DOCUMENTO}
      `
    );

    return { documento, arquivoAntigo: antigo.arquivoId };
  });
}

/**
 * Reimportação sem mudança no conteúdo: só atualiza a data da importação (não reprocessa nem
 * gasta embeddings).
 *
 * @param {string} tenantId
 * @param {string} id
 * @param {string | null} urlCanonica
 * @returns {Promise<DocumentoSalvo | null>}
 */
export function marcarComoReimportado(tenantId, id, urlCanonica) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {DocumentoSalvo[]} */ (
      await tx.$queryRaw`
        UPDATE modulo_atendimento.documentos_conhecimento
        SET
          importado_em = CURRENT_TIMESTAMP,
          url_canonica = ${urlCanonica}
        WHERE
          tenant_id = ${tenantId}::uuid
          AND id = ${id}::uuid
          AND origem = 'url'
        RETURNING
          ${COLUNAS_DO_DOCUMENTO}
      `
    );

    return linhas[0] ?? null;
  });
}
