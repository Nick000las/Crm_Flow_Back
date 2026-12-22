/**
 * @file ADAPTER: documentos e trechos da base de conhecimento (`documentos_conhecimento` e
 * `trechos_conhecimento`, migration 0121), incluindo a busca vetorial escopada ao tenant.
 */
import { Prisma } from '@prisma/client';

import { getTenantClient } from '#core/db/tenantClient.js';

/**
 * Tudo passa por `getTenantClient` (RLS) e filtra `tenant_id` explicitamente. O embedding vai e
 * volta como texto (`'[0.1,0.2,...]'::vector`). Nenhuma função aqui loga texto de documento.
 *
 * @typedef {{
 *   id: string, nome: string, tipo: string, tamanhoBytes: number, estado: string,
 *   motivoErro: string | null, versao: number, paginas: number | null, totalTrechos: number,
 *   totalTokens: number, arquivoId: string | null, criadoEm: Date, atualizadoEm: Date,
 *   processadoEm: Date | null, origem: string, url: string | null, urlCanonica: string | null,
 *   importadoEm: Date | null, arquivadoEm: Date | null, validoAte: Date | null,
 *   categoria: string | null,
 * }} DocumentoSalvo
 * @typedef {{ campo: string, antes: string | null, depois: string | null }} LinhaDeAuditoria
 * @typedef {{ posicao: number, texto: string, pagina: number | null, tokens: number,
 *   embedding: number[] }} TrechoParaGravar
 * @typedef {{ trechoId: string, documentoId: string, documento: string, posicao: number,
 *   pagina: number | null, texto: string, distancia: number }} TrechoEncontrado
 */

const COLUNAS = Prisma.sql`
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
  importado_em AS "importadoEm",
  arquivado_em AS "arquivadoEm",
  valido_ate AS "validoAte",
  categoria
`;

/** @param {number[]} vetor */
const textoDoVetor = (vetor) => `[${vetor.join(',')}]`;

/**
 * @param {string} tenantId
 * @returns {Promise<number>}
 */
export function contarDocumentos(tenantId) {
  return getTenantClient(tenantId, async (tx) => {
    const [{ total }] = /** @type {{ total: number }[]} */ (
      await tx.$queryRaw`
        SELECT
          count(*)::int AS total
        FROM
          modulo_atendimento.documentos_conhecimento
        WHERE
          tenant_id = ${tenantId}::uuid
      `
    );

    return total;
  });
}

/**
 * @param {string} tenantId
 * @param {string} hash
 * @returns {Promise<string | null>}  o id do documento com o mesmo conteúdo
 */
export function buscarIdPorHash(tenantId, hash) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {{ id: string }[]} */ (
      await tx.$queryRaw`
        SELECT
          id::text AS id
        FROM
          modulo_atendimento.documentos_conhecimento
        WHERE
          tenant_id = ${tenantId}::uuid
          AND hash_sha256 = ${hash}
      `
    );

    return linhas[0]?.id ?? null;
  });
}

/**
 * Insere em `enviado`, versão 1. Mesmo hash no tenant (corrida entre dois envios): não insere
 * e devolve `null`.
 *
 * @param {string} tenantId
 * @param {{ nome: string, tipo: string, tamanhoBytes: number, hash: string, arquivoId: string,
 *   enviadoPor: string | null, validoAte?: Date | null, validoAteTexto?: string | null }} dados
 *   com `validoAte`, a validade já nasce gravada e auditada
 * @returns {Promise<DocumentoSalvo | null>}
 */
export function inserirDocumento(tenantId, dados) {
  const validoAte = dados.validoAte ?? null;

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
            valido_ate
          )
        VALUES
          (
            ${tenantId}::uuid,
            ${dados.nome},
            ${dados.tipo},
            ${dados.tamanhoBytes}::int,
            ${dados.hash},
            ${dados.arquivoId}::uuid,
            ${dados.enviadoPor}::uuid,
            ${validoAte}::timestamptz
          )
        ON CONFLICT (tenant_id, hash_sha256) DO NOTHING
        RETURNING
          ${COLUNAS}
      `
    );

    const inserido = linhas[0] ?? null;

    if (inserido && validoAte) {
      await tx.$executeRaw`
        INSERT INTO
          modulo_atendimento.documentos_conhecimento_auditoria (tenant_id, documento_id, nome, campo, antes, depois, usuario_id)
        VALUES
          (
            ${tenantId}::uuid,
            ${inserido.id}::uuid,
            ${inserido.nome},
            'validade',
            NULL,
            ${dados.validoAteTexto},
            ${dados.enviadoPor}::uuid
          )
      `;
    }

    return inserido;
  });
}

/**
 * @param {string} tenantId
 * @returns {Promise<DocumentoSalvo[]>}  do mais novo ao mais antigo
 */
export function listarDocumentos(tenantId) {
  return getTenantClient(
    tenantId,
    async (tx) =>
      /** @type {DocumentoSalvo[]} */ (
        await tx.$queryRaw`
          SELECT
            ${COLUNAS}
          FROM
            modulo_atendimento.documentos_conhecimento
          WHERE
            tenant_id = ${tenantId}::uuid
          ORDER BY
            created_at DESC,
            id
        `
      ),
  );
}

/**
 * @param {string} tenantId
 * @param {string} id
 * @returns {Promise<DocumentoSalvo | null>}
 */
export function buscarDocumento(tenantId, id) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {DocumentoSalvo[]} */ (
      await tx.$queryRaw`
        SELECT
          ${COLUNAS}
        FROM
          modulo_atendimento.documentos_conhecimento
        WHERE
          tenant_id = ${tenantId}::uuid
          AND id = ${id}::uuid
      `
    );

    return linhas[0] ?? null;
  });
}

/**
 * Apaga o documento (os trechos saem em CASCADE).
 *
 * @param {string} tenantId
 * @param {string} id
 * @returns {Promise<{ arquivoId: string | null } | null>}  `null`: não existia
 */
export function excluirDocumento(tenantId, id) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {{ arquivoId: string | null }[]} */ (
      await tx.$queryRaw`
        DELETE FROM modulo_atendimento.documentos_conhecimento
        WHERE
          tenant_id = ${tenantId}::uuid
          AND id = ${id}::uuid
        RETURNING
          arquivo_id::text AS "arquivoId"
      `
    );

    return linhas[0] ?? null;
  });
}

/**
 * Nova versão para reprocessar: volta a `enviado`, sem motivo. Os trechos da versão anterior
 * continuam até a nova gravar (a busca segue respondendo).
 *
 * @param {string} tenantId
 * @param {string} id
 * @returns {Promise<DocumentoSalvo | null>}
 */
export function novaVersao(tenantId, id) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {DocumentoSalvo[]} */ (
      await tx.$queryRaw`
        UPDATE modulo_atendimento.documentos_conhecimento
        SET
          versao = versao + 1,
          estado = 'enviado',
          motivo_erro = NULL
        WHERE
          tenant_id = ${tenantId}::uuid
          AND id = ${id}::uuid
        RETURNING
          ${COLUNAS}
      `
    );

    return linhas[0] ?? null;
  });
}

/**
 * Marca `processando` se a versão ainda vale.
 *
 * @param {string} tenantId
 * @param {string} id
 * @param {number} versao
 * @returns {Promise<boolean>}
 */
export function marcarProcessando(tenantId, id, versao) {
  return getTenantClient(tenantId, async (tx) => {
    const total = await tx.$executeRaw`
      UPDATE modulo_atendimento.documentos_conhecimento
      SET
        estado = 'processando',
        motivo_erro = NULL
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${id}::uuid
        AND versao = ${versao}::int
    `;

    return total > 0;
  });
}

/**
 * Marca `erro` com o motivo (se a versão ainda vale) e tira os trechos: documento com erro não
 * alimenta o bot.
 *
 * @param {string} tenantId
 * @param {string} id
 * @param {number} versao
 * @param {string} motivo
 * @returns {Promise<boolean>}
 */
export function marcarErro(tenantId, id, versao, motivo) {
  return getTenantClient(tenantId, async (tx) => {
    const total = await tx.$executeRaw`
      UPDATE modulo_atendimento.documentos_conhecimento
      SET
        estado = 'erro',
        motivo_erro = ${motivo},
        total_trechos = 0,
        total_tokens = 0,
        processado_em = CURRENT_TIMESTAMP
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${id}::uuid
        AND versao = ${versao}::int
    `;

    if (total === 0) {
      return false;
    }

    await tx.$executeRaw`
      DELETE FROM modulo_atendimento.trechos_conhecimento
      WHERE
        tenant_id = ${tenantId}::uuid
        AND documento_id = ${id}::uuid
    `;

    return true;
  });
}

/**
 * Troca os trechos do documento numa transação e marca `pronto`: trava a linha, confere a
 * versão (outra versão ou documento apagado: não grava e devolve `false`), apaga os trechos
 * anteriores e insere os novos. Repetir não duplica.
 *
 * @param {string} tenantId
 * @param {string} id
 * @param {{ versao: number, paginas: number | null, totalTokens: number,
 *   trechos: TrechoParaGravar[] }} resultado
 * @returns {Promise<boolean>}
 */
export function gravarTrechos(tenantId, id, { versao, paginas, totalTokens, trechos }) {
  return getTenantClient(tenantId, async (tx) => {
    const atual = /** @type {{ versao: number }[]} */ (
      await tx.$queryRaw`
        SELECT
          versao
        FROM
          modulo_atendimento.documentos_conhecimento
        WHERE
          tenant_id = ${tenantId}::uuid
          AND id = ${id}::uuid
        FOR UPDATE
      `
    );

    if (atual[0]?.versao !== versao) {
      return false;
    }

    await tx.$executeRaw`
      DELETE FROM modulo_atendimento.trechos_conhecimento
      WHERE
        tenant_id = ${tenantId}::uuid
        AND documento_id = ${id}::uuid
    `;

    const linhas = trechos.map(
      (trecho) => Prisma.sql`(
        ${tenantId}::uuid,
        ${id}::uuid,
        ${trecho.posicao}::int,
        ${trecho.texto},
        ${trecho.pagina}::int,
        ${trecho.tokens}::int,
        ${textoDoVetor(trecho.embedding)}::vector
      )`,
    );

    if (linhas.length > 0) {
      await tx.$executeRaw`
        INSERT INTO
          modulo_atendimento.trechos_conhecimento (tenant_id, documento_id, posicao, texto, pagina, tokens, embedding)
        VALUES
          ${Prisma.join(linhas)}
      `;
    }

    await tx.$executeRaw`
      UPDATE modulo_atendimento.documentos_conhecimento
      SET
        estado = 'pronto',
        motivo_erro = NULL,
        paginas = ${paginas}::int,
        total_trechos = ${trechos.length}::int,
        total_tokens = ${totalTokens}::int,
        processado_em = CURRENT_TIMESTAMP
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${id}::uuid
    `;

    return true;
  });
}

/**
 * Top-k por distância de cosseno, só do tenant (RLS + filtro explícito) e só de documento
 * `pronto` ou em reprocessamento (`enviado`/`processando` com trechos da versão anterior).
 * Liga o `hnsw.iterative_scan` (pgvector 0.8+): o índice continua varrendo até achar `limite`
 * trechos do tenant, em vez de devolver menos por causa do filtro.
 *
 * @param {string} tenantId
 * @param {{ vetor: number[], limite: number, efSearch: number }} consulta
 * @returns {Promise<TrechoEncontrado[]>}
 */
export function buscarTrechosPorVetor(tenantId, { vetor, limite, efSearch }) {
  return getTenantClient(tenantId, async (tx) => {
    await tx.$queryRaw`
      SELECT
        set_config('hnsw.iterative_scan', 'relaxed_order', TRUE),
        set_config('hnsw.ef_search', ${String(efSearch)}, TRUE)
    `;

    const consulta = textoDoVetor(vetor);

    return /** @type {TrechoEncontrado[]} */ (
      await tx.$queryRaw`
        WITH
          candidatos AS MATERIALIZED (
            SELECT
              t.id,
              t.documento_id,
              t.posicao,
              t.pagina,
              t.texto,
              t.embedding <=> ${consulta}::vector AS distancia
            FROM
              modulo_atendimento.trechos_conhecimento t
              JOIN modulo_atendimento.documentos_conhecimento d ON d.tenant_id = t.tenant_id
              AND d.id = t.documento_id
            WHERE
              t.tenant_id = ${tenantId}::uuid
              AND d.estado <> 'erro'
            ORDER BY
              t.embedding <=> ${consulta}::vector
            LIMIT
              ${limite}::int
          )
        SELECT
          c.id::text AS "trechoId",
          c.documento_id::text AS "documentoId",
          d.nome AS documento,
          c.posicao,
          c.pagina,
          c.texto,
          c.distancia::float8 AS distancia
        FROM
          candidatos c
          JOIN modulo_atendimento.documentos_conhecimento d ON d.tenant_id = ${tenantId}::uuid
          AND d.id = c.documento_id
        ORDER BY
          c.distancia,
          c.documento_id,
          c.posicao
      `
    );
  });
}

/**
 * S2-C05: grava validade, arquivamento e categoria do documento e a trilha de auditoria, numa
 * transação (RLS e filtro de tenant). Documento inexistente: `null`, nada gravado.
 *
 * @param {string} tenantId
 * @param {string} id
 * @param {{ validoAte: Date | null, arquivadoEm: Date | null, categoria: string }} valores
 * @param {{ usuarioId: string | null, nome: string, linhas: LinhaDeAuditoria[] }} auditoria
 * @returns {Promise<DocumentoSalvo | null>}
 */
export function atualizarConfiguracaoDoDocumento(tenantId, id, valores, auditoria) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {DocumentoSalvo[]} */ (
      await tx.$queryRaw`
        UPDATE modulo_atendimento.documentos_conhecimento
        SET
          valido_ate = ${valores.validoAte}::timestamptz,
          arquivado_em = ${valores.arquivadoEm}::timestamptz,
          categoria = ${valores.categoria}
        WHERE
          tenant_id = ${tenantId}::uuid
          AND id = ${id}::uuid
        RETURNING
          ${COLUNAS}
      `
    );

    const atualizado = linhas[0] ?? null;

    if (!atualizado || auditoria.linhas.length === 0) {
      return atualizado;
    }

    const registros = auditoria.linhas.map(
      (linha) => Prisma.sql`(
        ${tenantId}::uuid,
        ${id}::uuid,
        ${auditoria.nome},
        ${linha.campo},
        ${linha.antes},
        ${linha.depois},
        ${auditoria.usuarioId}::uuid
      )`,
    );

    await tx.$executeRaw`
      INSERT INTO
        modulo_atendimento.documentos_conhecimento_auditoria (tenant_id, documento_id, nome, campo, antes, depois, usuario_id)
      VALUES
        ${Prisma.join(registros)}
    `;

    return atualizado;
  });
}
