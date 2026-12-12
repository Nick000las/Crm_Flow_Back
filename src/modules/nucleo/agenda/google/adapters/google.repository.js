/**
 * @file ADAPTER: as tabelas da integração com o Google (migrations 0150 e 0151, S2-B04): a
 * conexão de cada usuário (tokens já cifrados pelo service), o vínculo calendário → recurso, o
 * cache de ocupado e o outbox de sincronização de cada reserva, mais a linha do `audit_log`
 * (core) de conectar e desconectar. Toda query passa por `getTenantClient` (RLS) e ainda filtra
 * `tenant_id`; só a varredura do worker usa o cliente administrativo (lista tenants).
 */
import { Prisma } from '@prisma/client';

import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';

/**
 * @typedef {object} ConexaoRow
 * @property {string} id
 * @property {string} usuario_id
 * @property {string | null} conta_google
 * @property {string} refresh_token_cifrado
 * @property {string | null} access_token_cifrado
 * @property {Date | null} access_expira_em
 * @property {number} chave_versao
 * @property {string} escopos
 * @property {string} estado
 * @property {string | null} ultimo_erro_codigo
 * @property {Date} conectada_em
 *
 * @typedef {object} VinculoRow
 * @property {string} id
 * @property {string} recurso_id
 * @property {string} conexao_id
 * @property {string} calendario_id
 * @property {string} calendario_nome
 * @property {Date | null} ocupado_de
 * @property {Date | null} ocupado_ate
 * @property {Date | null} ocupado_lido_em
 * @property {string | null} leitura_estado
 *
 * @typedef {object} SincronizacaoRow
 * @property {string} id
 * @property {string} reserva_id
 * @property {string | null} conexao_id
 * @property {string | null} calendario_id
 * @property {string | null} evento_externo_id
 * @property {string} estado
 * @property {number} tentativas
 * @property {Date} proxima_tentativa_em
 * @property {string | null} ultimo_erro_codigo
 */

const FIRST_RESULT_INDEX = 0;
const primeiro = (rows) => rows[FIRST_RESULT_INDEX];

/** Colunas de `ConexaoRow`. Texto fixo deste arquivo: único motivo pra `Prisma.raw`. */
const COLUNAS_DA_CONEXAO = Prisma.raw(`
  id::text, usuario_id::text, conta_google, refresh_token_cifrado, access_token_cifrado,
  access_expira_em, chave_versao, escopos, estado, ultimo_erro_codigo, conectada_em
`);

const COLUNAS_DO_VINCULO = Prisma.raw(`
  id::text, recurso_id::text, conexao_id::text, calendario_id, calendario_nome, ocupado_de,
  ocupado_ate, ocupado_lido_em, leitura_estado
`);

const COLUNAS_DA_SINCRONIZACAO = Prisma.raw(`
  id::text, reserva_id::text, conexao_id::text, calendario_id, evento_externo_id, estado,
  tentativas, proxima_tentativa_em, ultimo_erro_codigo
`);

/**
 * Linha do `audit_log` (core, append-only): só o fato e a conexão, nunca token nem conta.
 *
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @param {string} tenantId
 * @param {{ usuarioId: string | null, acao: string, entidade: string, entidadeId: string }} linha
 */
function auditar(tx, tenantId, { usuarioId, acao, entidade, entidadeId }) {
  return tx.$executeRaw`
    INSERT INTO
      audit_log (tenant_id, usuario_id, acao, entidade, entidade_id, detalhes)
    VALUES
      (${tenantId}::uuid, ${usuarioId}::uuid, ${acao}, ${entidade}, ${entidadeId}::uuid, '{}'::jsonb)
  `;
}

// --- Conexão ---------------------------------------------------------------------------------

/**
 * @param {string} tenantId
 * @param {string} usuarioId
 * @returns {Promise<ConexaoRow | undefined>}
 */
export function buscarConexaoDoUsuario(tenantId, usuarioId) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      SELECT
        ${COLUNAS_DA_CONEXAO}
      FROM
        modulo_agenda.google_conexao
      WHERE
        tenant_id = ${tenantId}::uuid
        AND usuario_id = ${usuarioId}::uuid
    `.then(primeiro),
  );
}

/**
 * @param {string} tenantId
 * @param {string} conexaoId
 * @returns {Promise<ConexaoRow | undefined>}
 */
export function buscarConexao(tenantId, conexaoId) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      SELECT
        ${COLUNAS_DA_CONEXAO}
      FROM
        modulo_agenda.google_conexao
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${conexaoId}::uuid
    `.then(primeiro),
  );
}

/**
 * Grava (ou regrava, ao reconectar) a conexão do usuário, já com os tokens cifrados, e a linha
 * de auditoria, na mesma transação. Reconectar sem refresh token novo mantém o antigo.
 *
 * @param {string} tenantId
 * @param {{ usuarioId: string, contaGoogle: string | null, refreshCifrado: string | null,
 *   accessCifrado: string, accessExpiraEm: Date, chaveVersao: number, escopos: string,
 *   acaoDeAuditoria: string, entidadeDeAuditoria: string }} dados
 * @returns {Promise<ConexaoRow | undefined>}  `undefined`: sem refresh token (nem novo, nem antigo)
 */
export function gravarConexao(tenantId, dados) {
  return getTenantClient(tenantId, async (tx) => {
    const [gravada] = await tx.$queryRaw`
      INSERT INTO
        modulo_agenda.google_conexao (
          tenant_id,
          usuario_id,
          conta_google,
          refresh_token_cifrado,
          access_token_cifrado,
          access_expira_em,
          chave_versao,
          escopos
        )
      SELECT
        ${tenantId}::uuid,
        ${dados.usuarioId}::uuid,
        ${dados.contaGoogle},
        COALESCE(
          ${dados.refreshCifrado}::text,
          (
            SELECT
              refresh_token_cifrado
            FROM
              modulo_agenda.google_conexao
            WHERE
              tenant_id = ${tenantId}::uuid
              AND usuario_id = ${dados.usuarioId}::uuid
              AND chave_versao = ${dados.chaveVersao}::smallint
          )
        ),
        ${dados.accessCifrado},
        ${dados.accessExpiraEm},
        ${dados.chaveVersao}::smallint,
        ${dados.escopos}
      WHERE
        COALESCE(
          ${dados.refreshCifrado}::text,
          (
            SELECT
              refresh_token_cifrado
            FROM
              modulo_agenda.google_conexao
            WHERE
              tenant_id = ${tenantId}::uuid
              AND usuario_id = ${dados.usuarioId}::uuid
              AND chave_versao = ${dados.chaveVersao}::smallint
          )
        ) IS NOT NULL
      ON CONFLICT (tenant_id, usuario_id) DO UPDATE
      SET
        conta_google = EXCLUDED.conta_google,
        refresh_token_cifrado = EXCLUDED.refresh_token_cifrado,
        access_token_cifrado = EXCLUDED.access_token_cifrado,
        access_expira_em = EXCLUDED.access_expira_em,
        chave_versao = EXCLUDED.chave_versao,
        escopos = EXCLUDED.escopos,
        estado = 'conectada',
        ultimo_erro_codigo = NULL,
        conectada_em = CURRENT_TIMESTAMP,
        updated_at = CURRENT_TIMESTAMP
      RETURNING
        ${COLUNAS_DA_CONEXAO}
    `;

    if (!gravada) {
      return undefined;
    }

    await auditar(tx, tenantId, {
      usuarioId: dados.usuarioId,
      acao: dados.acaoDeAuditoria,
      entidade: dados.entidadeDeAuditoria,
      entidadeId: gravada.id,
    });

    return gravada;
  });
}

/**
 * Troca o access token (e, na rotação da chave, o refresh token recifrado).
 *
 * @param {string} tenantId
 * @param {string} conexaoId
 * @param {{ accessCifrado: string, accessExpiraEm: Date, chaveVersao: number,
 *   refreshCifrado: string | null }} dados
 */
export function atualizarAccessToken(tenantId, conexaoId, dados) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$executeRaw`
      UPDATE modulo_agenda.google_conexao
      SET
        access_token_cifrado = ${dados.accessCifrado},
        access_expira_em = ${dados.accessExpiraEm},
        refresh_token_cifrado = COALESCE(${dados.refreshCifrado}::text, refresh_token_cifrado),
        chave_versao = ${dados.chaveVersao}::smallint,
        updated_at = CURRENT_TIMESTAMP
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${conexaoId}::uuid
    `,
  );
}

/**
 * Marca a conexão para reautorizar (o Google recusou o token) e audita, uma vez só.
 *
 * @param {string} tenantId
 * @param {string} conexaoId
 * @param {{ codigo: string, acaoDeAuditoria: string, entidadeDeAuditoria: string }} dados
 * @returns {Promise<boolean>} se mudou agora
 */
export function marcarConexaoParaReautorizar(tenantId, conexaoId, dados) {
  return getTenantClient(tenantId, async (tx) => {
    const mudadas = await tx.$queryRaw`
      UPDATE modulo_agenda.google_conexao
      SET
        estado = 'reautorizar',
        ultimo_erro_codigo = ${dados.codigo},
        access_token_cifrado = NULL,
        access_expira_em = NULL,
        updated_at = CURRENT_TIMESTAMP
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${conexaoId}::uuid
        AND estado = 'conectada'
      RETURNING
        usuario_id::text
    `;

    if (mudadas.length === 0) {
      return false;
    }

    await auditar(tx, tenantId, {
      usuarioId: mudadas[FIRST_RESULT_INDEX].usuario_id,
      acao: dados.acaoDeAuditoria,
      entidade: dados.entidadeDeAuditoria,
      entidadeId: conexaoId,
    });

    return true;
  });
}

/**
 * Apaga a conexão (os vínculos e o cache saem em cascata; as sincronizações perdem a conexão) e
 * audita, na mesma transação.
 *
 * @param {string} tenantId
 * @param {{ conexaoId: string, usuarioId: string, acaoDeAuditoria: string,
 *   entidadeDeAuditoria: string }} dados
 * @returns {Promise<boolean>}
 */
export function apagarConexao(tenantId, dados) {
  return getTenantClient(tenantId, async (tx) => {
    const apagadas = await tx.$executeRaw`
      DELETE FROM modulo_agenda.google_conexao
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${dados.conexaoId}::uuid
    `;

    if (apagadas === 0) {
      return false;
    }

    await auditar(tx, tenantId, {
      usuarioId: dados.usuarioId,
      acao: dados.acaoDeAuditoria,
      entidade: dados.entidadeDeAuditoria,
      entidadeId: dados.conexaoId,
    });

    return true;
  });
}

// --- Vínculo ---------------------------------------------------------------------------------

/**
 * Os vínculos de uma conexão, com o nome do recurso e as contagens da sincronização.
 *
 * @param {string} tenantId
 * @param {string} conexaoId
 * @returns {Promise<(VinculoRow & { recurso_nome: string, pendentes: number,
 *   falhas: number })[]>}
 */
export function listarVinculosDaConexao(tenantId, conexaoId) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        v.id::text,
        v.recurso_id::text,
        v.conexao_id::text,
        v.calendario_id,
        v.calendario_nome,
        v.ocupado_de,
        v.ocupado_ate,
        v.ocupado_lido_em,
        v.leitura_estado,
        r.nome AS recurso_nome,
        (
          SELECT
            count(*)::int
          FROM
            modulo_agenda.google_sincronizacao s
            JOIN modulo_agenda.reserva rs ON rs.tenant_id = s.tenant_id
            AND rs.id = s.reserva_id
          WHERE
            s.tenant_id = v.tenant_id
            AND rs.recurso_id = v.recurso_id
            AND s.estado = 'pendente'
        ) AS pendentes,
        (
          SELECT
            count(*)::int
          FROM
            modulo_agenda.google_sincronizacao s
            JOIN modulo_agenda.reserva rs ON rs.tenant_id = s.tenant_id
            AND rs.id = s.reserva_id
          WHERE
            s.tenant_id = v.tenant_id
            AND rs.recurso_id = v.recurso_id
            AND s.estado = 'falhou'
        ) AS falhas
      FROM
        modulo_agenda.google_vinculo v
        JOIN modulo_agenda.recurso r ON r.tenant_id = v.tenant_id
        AND r.id = v.recurso_id
      WHERE
        v.tenant_id = ${tenantId}::uuid
        AND v.conexao_id = ${conexaoId}::uuid
      ORDER BY
        r.nome
    `,
  );
}

/**
 * O vínculo do recurso, com o estado da conexão dele.
 *
 * @param {string} tenantId
 * @param {string} recursoId
 * @returns {Promise<(VinculoRow & { conexao_estado: string }) | undefined>}
 */
export function buscarVinculoDoRecurso(tenantId, recursoId) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      SELECT
        v.id::text,
        v.recurso_id::text,
        v.conexao_id::text,
        v.calendario_id,
        v.calendario_nome,
        v.ocupado_de,
        v.ocupado_ate,
        v.ocupado_lido_em,
        v.leitura_estado,
        c.estado AS conexao_estado
      FROM
        modulo_agenda.google_vinculo v
        JOIN modulo_agenda.google_conexao c ON c.tenant_id = v.tenant_id
        AND c.id = v.conexao_id
      WHERE
        v.tenant_id = ${tenantId}::uuid
        AND v.recurso_id = ${recursoId}::uuid
    `.then(primeiro),
  );
}

/**
 * Cria ou troca o vínculo do recurso. Trocar de calendário zera o cache de ocupado.
 *
 * @param {string} tenantId
 * @param {{ recursoId: string, conexaoId: string, calendarioId: string, calendarioNome: string,
 *   criadoPorId: string | null }} dados
 * @returns {Promise<VinculoRow>}
 */
export function gravarVinculo(tenantId, dados) {
  return getTenantClient(tenantId, async (tx) => {
    const [vinculo] = await tx.$queryRaw`
      INSERT INTO
        modulo_agenda.google_vinculo (
          tenant_id,
          recurso_id,
          conexao_id,
          calendario_id,
          calendario_nome,
          criado_por_id
        )
      VALUES
        (
          ${tenantId}::uuid,
          ${dados.recursoId}::uuid,
          ${dados.conexaoId}::uuid,
          ${dados.calendarioId},
          ${dados.calendarioNome},
          ${dados.criadoPorId}::uuid
        )
      ON CONFLICT (tenant_id, recurso_id) DO UPDATE
      SET
        conexao_id = EXCLUDED.conexao_id,
        calendario_id = EXCLUDED.calendario_id,
        calendario_nome = EXCLUDED.calendario_nome,
        criado_por_id = EXCLUDED.criado_por_id,
        ocupado_de = NULL,
        ocupado_ate = NULL,
        ocupado_lido_em = NULL,
        leitura_estado = NULL,
        leitura_erro_codigo = NULL,
        updated_at = CURRENT_TIMESTAMP
      RETURNING
        ${COLUNAS_DO_VINCULO}
    `;

    await tx.$executeRaw`
      DELETE FROM modulo_agenda.google_ocupado
      WHERE
        tenant_id = ${tenantId}::uuid
        AND vinculo_id = ${vinculo.id}::uuid
    `;

    return vinculo;
  });
}

/**
 * @param {string} tenantId
 * @param {string} recursoId
 * @returns {Promise<number>}
 */
export function apagarVinculo(tenantId, recursoId) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$executeRaw`
      DELETE FROM modulo_agenda.google_vinculo
      WHERE
        tenant_id = ${tenantId}::uuid
        AND recurso_id = ${recursoId}::uuid
    `,
  );
}

// --- Ocupado (cache) -------------------------------------------------------------------------

/**
 * Os ocupados guardados do vínculo que tocam `[de, ate)`.
 *
 * @param {string} tenantId
 * @param {string} vinculoId
 * @param {{ de: Date, ate: Date }} janela
 * @returns {Promise<{ evento_id: string, inicio: Date, fim: Date }[]>}
 */
export function listarOcupadosDoVinculo(tenantId, vinculoId, { de, ate }) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        evento_id,
        inicio,
        fim
      FROM
        modulo_agenda.google_ocupado
      WHERE
        tenant_id = ${tenantId}::uuid
        AND vinculo_id = ${vinculoId}::uuid
        AND inicio < ${ate}
        AND fim > ${de}
      ORDER BY
        inicio
    `,
  );
}

/**
 * Troca o cache do vínculo pela leitura nova, na mesma transação, e marca a leitura `ok`.
 *
 * @param {string} tenantId
 * @param {string} vinculoId
 * @param {{ de: Date, ate: Date, lidoEm: Date,
 *   ocupados: { eventoId: string, inicio: Date, fim: Date }[] }} leitura
 */
export function trocarOcupadosDoVinculo(tenantId, vinculoId, leitura) {
  const eventos = leitura.ocupados.map((ocupado) => ocupado.eventoId);
  const inicios = leitura.ocupados.map((ocupado) => ocupado.inicio.toISOString());
  const fins = leitura.ocupados.map((ocupado) => ocupado.fim.toISOString());

  return getTenantClient(tenantId, async (tx) => {
    await tx.$executeRaw`
      DELETE FROM modulo_agenda.google_ocupado
      WHERE
        tenant_id = ${tenantId}::uuid
        AND vinculo_id = ${vinculoId}::uuid
    `;

    if (eventos.length > 0) {
      await tx.$executeRaw`
        INSERT INTO
          modulo_agenda.google_ocupado (tenant_id, vinculo_id, evento_id, inicio, fim)
        SELECT
          ${tenantId}::uuid,
          ${vinculoId}::uuid,
          evento,
          inicio,
          fim
        FROM
          unnest(${eventos}::TEXT[], ${inicios}::TIMESTAMPTZ[], ${fins}::TIMESTAMPTZ[]) AS lido (evento, inicio, fim)
      `;
    }

    await tx.$executeRaw`
      UPDATE modulo_agenda.google_vinculo
      SET
        ocupado_de = ${leitura.de},
        ocupado_ate = ${leitura.ate},
        ocupado_lido_em = ${leitura.lidoEm},
        leitura_estado = 'ok',
        leitura_erro_codigo = NULL
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${vinculoId}::uuid
    `;
  });
}

/**
 * A última leitura do vínculo falhou: o cache fica como está.
 *
 * @param {string} tenantId
 * @param {string} vinculoId
 * @param {string} codigo
 */
export function marcarLeituraIndisponivel(tenantId, vinculoId, codigo) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$executeRaw`
      UPDATE modulo_agenda.google_vinculo
      SET
        leitura_estado = 'google_indisponivel',
        leitura_erro_codigo = ${codigo}
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${vinculoId}::uuid
    `,
  );
}

// --- Sincronização (outbox de escrita) -------------------------------------------------------

/**
 * @param {string} tenantId
 * @param {string} reservaId
 * @returns {Promise<SincronizacaoRow | undefined>}
 */
export function buscarSincronizacao(tenantId, reservaId) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      SELECT
        ${COLUNAS_DA_SINCRONIZACAO}
      FROM
        modulo_agenda.google_sincronizacao
      WHERE
        tenant_id = ${tenantId}::uuid
        AND reserva_id = ${reservaId}::uuid
    `.then(primeiro),
  );
}

/**
 * Marca a reserva para sincronizar já (idempotente: a linha é uma por reserva).
 *
 * @param {string} tenantId
 * @param {string} reservaId
 * @param {Date} agora
 */
export function marcarSincronizacaoPendente(tenantId, reservaId, agora) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$executeRaw`
      INSERT INTO
        modulo_agenda.google_sincronizacao (tenant_id, reserva_id, proxima_tentativa_em)
      VALUES
        (${tenantId}::uuid, ${reservaId}::uuid, ${agora})
      ON CONFLICT (tenant_id, reserva_id) DO UPDATE
      SET
        estado = 'pendente',
        tentativas = 0,
        proxima_tentativa_em = EXCLUDED.proxima_tentativa_em,
        ultimo_erro_codigo = NULL,
        updated_at = CURRENT_TIMESTAMP
    `,
  );
}

/**
 * Os tenants com sincronização pendente vencida (varredura do worker, cliente administrativo:
 * só ids de tenant, nada do conteúdo).
 *
 * @param {Date} agora
 * @returns {Promise<string[]>}
 */
export async function tenantsComSincronizacaoPendente(agora) {
  const linhas = await getAdminClient().$queryRaw`
    SELECT DISTINCT
      tenant_id::text
    FROM
      modulo_agenda.google_sincronizacao
    WHERE
      estado = 'pendente'
      AND proxima_tentativa_em <= ${agora}
  `;

  return linhas.map((linha) => linha.tenant_id);
}

/**
 * Reserva um lote de pendentes vencidas para esta rodada: empurra `proxima_tentativa_em` para
 * `agora + posse` (outra instância não pega a mesma enquanto esta trabalha) e devolve as linhas.
 *
 * @param {string} tenantId
 * @param {{ agora: Date, posseAte: Date, limite: number }} pedido
 * @returns {Promise<SincronizacaoRow[]>}
 */
export function reservarSincronizacoesPendentes(tenantId, { agora, posseAte, limite }) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      UPDATE modulo_agenda.google_sincronizacao s
      SET
        proxima_tentativa_em = ${posseAte},
        updated_at = CURRENT_TIMESTAMP
      WHERE
        s.tenant_id = ${tenantId}::uuid
        AND s.id IN (
          SELECT
            id
          FROM
            modulo_agenda.google_sincronizacao
          WHERE
            tenant_id = ${tenantId}::uuid
            AND estado = 'pendente'
            AND proxima_tentativa_em <= ${agora}
          ORDER BY
            proxima_tentativa_em
          LIMIT
            ${limite}
          FOR UPDATE
            SKIP LOCKED
        )
      RETURNING
        s.id::text,
        s.reserva_id::text,
        s.conexao_id::text,
        s.calendario_id,
        s.evento_externo_id,
        s.estado,
        s.tentativas,
        s.proxima_tentativa_em,
        s.ultimo_erro_codigo
    `,
  );
}

/**
 * Grava o resultado de uma tentativa: onde o evento está agora e o novo estado.
 *
 * @param {string} tenantId
 * @param {string} id
 * @param {{ estado: string, tentativas: number, proximaTentativaEm: Date,
 *   ultimoErroCodigo: string | null, conexaoId: string | null, calendarioId: string | null,
 *   eventoExternoId: string | null, sincronizadaEm: Date | null }} resultado
 */
export function gravarResultadoDaSincronizacao(tenantId, id, resultado) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$executeRaw`
      UPDATE modulo_agenda.google_sincronizacao
      SET
        estado = ${resultado.estado},
        tentativas = ${resultado.tentativas}::int,
        proxima_tentativa_em = ${resultado.proximaTentativaEm},
        ultimo_erro_codigo = ${resultado.ultimoErroCodigo},
        conexao_id = ${resultado.conexaoId}::uuid,
        calendario_id = ${resultado.calendarioId},
        evento_externo_id = ${resultado.eventoExternoId},
        sincronizada_em = COALESCE(${resultado.sincronizadaEm}::timestamptz, sincronizada_em),
        updated_at = CURRENT_TIMESTAMP
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${id}::uuid
    `,
  );
}

/**
 * Volta para `pendente` as falhas ligadas à conexão (as que ela criou e as dos recursos
 * vinculados a ela).
 *
 * @param {string} tenantId
 * @param {string} conexaoId
 * @param {Date} agora
 * @returns {Promise<number>}
 */
export function reprocessarFalhasDaConexao(tenantId, conexaoId, agora) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$executeRaw`
      UPDATE modulo_agenda.google_sincronizacao s
      SET
        estado = 'pendente',
        tentativas = 0,
        proxima_tentativa_em = ${agora},
        updated_at = CURRENT_TIMESTAMP
      WHERE
        s.tenant_id = ${tenantId}::uuid
        AND s.estado = 'falhou'
        AND (
          s.conexao_id = ${conexaoId}::uuid
          OR s.reserva_id IN (
            SELECT
              r.id
            FROM
              modulo_agenda.reserva r
              JOIN modulo_agenda.google_vinculo v ON v.tenant_id = r.tenant_id
              AND v.recurso_id = r.recurso_id
            WHERE
              r.tenant_id = ${tenantId}::uuid
              AND v.conexao_id = ${conexaoId}::uuid
          )
        )
    `,
  );
}
