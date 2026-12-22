/**
 * @file ADAPTER: o que a qualidade do número (S3-D04) lê e grava: `qualidade_do_numero` (estado e
 * pausa, sob trava da linha), o histórico na tabela legada `quality_rating_history`, a contagem
 * das saídas recusadas nas últimas 24 h e as leituras sem tenant do webhook e da varredura.
 */
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';

/**
 * @typedef {object} LinhaDaQualidade
 * @property {string} canalId
 * @property {string} qualidade
 * @property {Date | null} qualidadeEm
 * @property {string | null} qualidadeOrigem
 * @property {string | null} limite
 * @property {Date | null} limiteEm
 * @property {string | null} ultimoEvento
 * @property {Date | null} verificadoEm
 * @property {boolean} errosAltos
 * @property {Date | null} errosEm
 * @property {string} nivel
 * @property {Date | null} nivelDesde
 * @property {string | null} liberadoAte
 * @property {Date | null} liberadoEm
 * @property {string | null} liberadoPorId
 *
 * @typedef {import('@prisma/client').Prisma.TransactionClient} Tx
 */

const primeiro = (/** @type {any[]} */ linhas) => linhas[0] ?? null;

/**
 * Os canais de WhatsApp desta WABA, de qualquer tenant, com os dígitos do número de exibição. É
 * leitura sem tenant (cliente admin), como `tenantsDaWaba`: o webhook chega sem tenant e o
 * `phone_number_quality_update` não traz o `phone_number_id`, só a WABA e o número.
 *
 * @param {string} wabaId
 * @returns {Promise<{ tenantId: string, canalId: string, digitos: string | null }[]>}
 */
export async function canaisDaWaba(wabaId) {
  return /** @type {any[]} */ (
    await getAdminClient().$queryRaw`
      SELECT
        tenant_id::text AS "tenantId",
        id::text AS "canalId",
        NULLIF(regexp_replace(COALESCE(numero_exibicao, ''), '[^0-9]', '', 'g'), '') AS digitos
      FROM
        modulo_atendimento.canais
      WHERE
        tipo = 'whatsapp'
        AND waba_id = ${wabaId}
      ORDER BY
        tenant_id,
        id
    `
  );
}

/**
 * Os canais ativos com token, de todos os tenants, para a varredura do worker.
 *
 * @returns {Promise<{ tenantId: string, canalId: string }[]>}
 */
export async function canaisParaVarrer() {
  return /** @type {any[]} */ (
    await getAdminClient().$queryRaw`
      SELECT
        tenant_id::text AS "tenantId",
        id::text AS "canalId"
      FROM
        modulo_atendimento.canais
      WHERE
        tipo = 'whatsapp'
        AND estado = 'ativo'
        AND token_cifrado IS NOT NULL
      ORDER BY
        tenant_id,
        id
    `
  );
}

/**
 * O canal do tenant, com o token cifrado (só para a chamada à Graph; nunca sai daqui para log).
 *
 * @param {string} tenantId
 * @param {string} canalId
 * @returns {Promise<{ id: string, nome: string, phoneNumberId: string, tokenCifrado: string | null,
 *   estado: string } | null>}
 */
export function lerCanal(tenantId, canalId) {
  return getTenantClient(tenantId, async (tx) =>
    primeiro(
      await tx.$queryRaw`
        SELECT
          id::text,
          nome,
          phone_number_id AS "phoneNumberId",
          token_cifrado AS "tokenCifrado",
          estado
        FROM
          modulo_atendimento.canais
        WHERE
          tenant_id = ${tenantId}::uuid
          AND id = ${canalId}::uuid
          AND tipo = 'whatsapp'
      `,
    ),
  );
}

/**
 * Quando a Graph foi consultada pela última vez para o canal (`null` se nunca).
 *
 * @param {string} tenantId
 * @param {string} canalId
 * @returns {Promise<Date | null>}
 */
export function lerVerificadoEm(tenantId, canalId) {
  return getTenantClient(tenantId, async (tx) => {
    const linha = primeiro(
      await tx.$queryRaw`
        SELECT
          verificado_em AS "verificadoEm"
        FROM
          modulo_atendimento.qualidade_do_numero
        WHERE
          tenant_id = ${tenantId}::uuid
          AND canal_id = ${canalId}::uuid
      `,
    );

    return linha?.verificadoEm ?? null;
  });
}

/**
 * Abre a transação do tenant e entrega ao caso de uso a linha do canal já travada (`FOR UPDATE`),
 * criada com os padrões se não existia. Sem o canal no tenant, o callback recebe `null`.
 *
 * @template T
 * @param {string} tenantId
 * @param {string} canalId
 * @param {(tx: Tx, linha: LinhaDaQualidade | null) => Promise<T>} casoDeUso
 * @returns {Promise<T>}
 */
export function comQualidadeTravada(tenantId, canalId, casoDeUso) {
  return getTenantClient(tenantId, async (tx) => {
    await tx.$executeRaw`
      INSERT INTO
        modulo_atendimento.qualidade_do_numero (tenant_id, canal_id)
      SELECT
        tenant_id,
        id
      FROM
        modulo_atendimento.canais
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${canalId}::uuid
      ON CONFLICT (tenant_id, canal_id) DO NOTHING
    `;

    const linha = primeiro(
      await tx.$queryRaw`
        SELECT
          canal_id::text AS "canalId",
          qualidade,
          qualidade_em AS "qualidadeEm",
          qualidade_origem AS "qualidadeOrigem",
          limite,
          limite_em AS "limiteEm",
          ultimo_evento AS "ultimoEvento",
          verificado_em AS "verificadoEm",
          erros_altos AS "errosAltos",
          erros_em AS "errosEm",
          nivel,
          nivel_desde AS "nivelDesde",
          liberado_ate AS "liberadoAte",
          liberado_em AS "liberadoEm",
          liberado_por_id::text AS "liberadoPorId"
        FROM
          modulo_atendimento.qualidade_do_numero
        WHERE
          tenant_id = ${tenantId}::uuid
          AND canal_id = ${canalId}::uuid
        FOR UPDATE
      `,
    );

    return casoDeUso(tx, linha);
  });
}

/**
 * Grava o estado decidido pelo serviço (todas as colunas mutáveis de uma vez).
 *
 * @param {Tx} tx
 * @param {string} tenantId
 * @param {LinhaDaQualidade} estado
 */
export async function gravarQualidade(tx, tenantId, estado) {
  await tx.$executeRaw`
    UPDATE modulo_atendimento.qualidade_do_numero
    SET
      qualidade = ${estado.qualidade},
      qualidade_em = ${estado.qualidadeEm}::timestamptz,
      qualidade_origem = ${estado.qualidadeOrigem},
      limite = ${estado.limite},
      limite_em = ${estado.limiteEm}::timestamptz,
      ultimo_evento = ${estado.ultimoEvento},
      verificado_em = ${estado.verificadoEm}::timestamptz,
      erros_altos = ${estado.errosAltos},
      erros_em = ${estado.errosEm}::timestamptz,
      nivel = ${estado.nivel},
      nivel_desde = ${estado.nivelDesde}::timestamptz,
      liberado_ate = ${estado.liberadoAte},
      liberado_em = ${estado.liberadoEm}::timestamptz,
      liberado_por_id = ${estado.liberadoPorId}::uuid,
      updated_at = CURRENT_TIMESTAMP
    WHERE
      tenant_id = ${tenantId}::uuid
      AND canal_id = ${estado.canalId}::uuid
  `;
}

/**
 * Uma linha no histórico legado (série temporal do MASTER_DOCUMENT 1.2.1), pelo
 * `phone_number_id` do canal. `rating` segue o CHECK da 0001 (GREEN, YELLOW, RED, UNKNOWN).
 *
 * @param {Tx} tx
 * @param {{ tenantId: string, canalId: string, rating: string, messagingTier: string | null,
 *   capturadoEm: Date }} linha
 */
export async function registrarHistorico(
  tx,
  { tenantId, canalId, rating, messagingTier, capturadoEm },
) {
  await tx.$executeRaw`
    INSERT INTO
      quality_rating_history (tenant_id, phone_number_id, rating, messaging_tier, captured_at)
    SELECT
      tenant_id,
      phone_number_id,
      ${rating},
      ${messagingTier},
      ${capturadoEm}::timestamptz
    FROM
      modulo_atendimento.canais
    WHERE
      tenant_id = ${tenantId}::uuid
      AND id = ${canalId}::uuid
  `;
}

/**
 * As saídas do canal desde `desde`: total, recusadas pela Meta e bloqueios (pelos códigos do C9
 * gravados em `erro_codigo`).
 *
 * @param {string} tenantId
 * @param {string} canalId
 * @param {{ desde: Date, codigosDeRecusa: readonly string[], codigosDeBloqueio: readonly string[] }} filtro
 * @returns {Promise<{ envios: number, recusas: number, bloqueios: number }>}
 */
export function contarSaidasDoCanal(
  tenantId,
  canalId,
  { desde, codigosDeRecusa, codigosDeBloqueio },
) {
  return getTenantClient(tenantId, async (tx) => {
    const [linha] = /** @type {{ envios: number, recusas: number, bloqueios: number }[]} */ (
      await tx.$queryRaw`
        SELECT
          COUNT(*)::int AS envios,
          COUNT(*) FILTER (
            WHERE
              erro_codigo = ANY (${codigosDeRecusa}::TEXT[])
          )::int AS recusas,
          COUNT(*) FILTER (
            WHERE
              erro_codigo = ANY (${codigosDeBloqueio}::TEXT[])
          )::int AS bloqueios
        FROM
          modulo_atendimento.mensagens
        WHERE
          tenant_id = ${tenantId}::uuid
          AND canal_id = ${canalId}::uuid
          AND direcao = 'saida'
          AND created_at >= ${desde}::timestamptz
      `
    );

    return linha ?? { envios: 0, recusas: 0, bloqueios: 0 };
  });
}

/**
 * A pausa gravada do canal (pelo id ou pela conversa); `null` se o canal não tem linha.
 *
 * @param {string} tenantId
 * @param {{ canalId?: string | null, conversaId?: string | null }} chave
 * @returns {Promise<{ canalId: string, nivel: string, liberadoAte: string | null } | null>}
 */
export function lerPausa(tenantId, { canalId = null, conversaId = null }) {
  return getTenantClient(tenantId, async (tx) =>
    primeiro(
      await tx.$queryRaw`
        SELECT
          q.canal_id::text AS "canalId",
          q.nivel,
          q.liberado_ate AS "liberadoAte"
        FROM
          modulo_atendimento.qualidade_do_numero q
        WHERE
          q.tenant_id = ${tenantId}::uuid
          AND q.canal_id = COALESCE(
            ${canalId}::uuid,
            (
              SELECT
                v.canal_id
              FROM
                modulo_atendimento.conversas v
              WHERE
                v.tenant_id = ${tenantId}::uuid
                AND v.id = ${conversaId}::uuid
            )
          )
      `,
    ),
  );
}

/**
 * Os canais de WhatsApp do tenant com o estado da qualidade (sem linha: os padrões).
 *
 * @param {string} tenantId
 * @returns {Promise<(LinhaDaQualidade & { nome: string })[]>}
 */
export function listarQualidadeDoTenant(tenantId) {
  return getTenantClient(
    tenantId,
    (tx) =>
      tx.$queryRaw`
        SELECT
          k.id::text AS "canalId",
          k.nome,
          COALESCE(q.qualidade, 'UNKNOWN') AS qualidade,
          q.qualidade_em AS "qualidadeEm",
          q.qualidade_origem AS "qualidadeOrigem",
          q.limite,
          q.limite_em AS "limiteEm",
          q.ultimo_evento AS "ultimoEvento",
          q.verificado_em AS "verificadoEm",
          COALESCE(q.erros_altos, FALSE) AS "errosAltos",
          q.erros_em AS "errosEm",
          COALESCE(q.nivel, 'nenhuma') AS nivel,
          q.nivel_desde AS "nivelDesde",
          q.liberado_ate AS "liberadoAte",
          q.liberado_em AS "liberadoEm",
          q.liberado_por_id::text AS "liberadoPorId"
        FROM
          modulo_atendimento.canais k
          LEFT JOIN modulo_atendimento.qualidade_do_numero q ON q.tenant_id = k.tenant_id
          AND q.canal_id = k.id
        WHERE
          k.tenant_id = ${tenantId}::uuid
          AND k.tipo = 'whatsapp'
        ORDER BY
          k.created_at,
          k.id
      `,
  );
}
