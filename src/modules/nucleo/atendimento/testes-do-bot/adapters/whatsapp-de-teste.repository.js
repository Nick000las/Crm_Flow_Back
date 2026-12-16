/**
 * @file ADAPTER: o número de teste do dono no WhatsApp (migration 0185, S2-A17) e as respostas do
 * bot nessa conversa. Toda função roda em `getTenantClient` (RLS) e ainda filtra `tenant_id`.
 * @layer repository
 */
import { getTenantClient } from '#core/db/tenantClient.js';

/**
 * @param {string} tenantId
 * @returns {Promise<{ numero: string, cadastradoEm: Date, cadastradoPorNome: string | null } | null>}
 */
export function lerNumeroDeTeste(tenantId) {
  return getTenantClient(tenantId, async (tx) => {
    const [linha] = await tx.$queryRaw`
      SELECT
        w.numero,
        w.created_at AS "cadastradoEm",
        u.nome AS "cadastradoPorNome"
      FROM
        modulo_atendimento.bot_whatsapp_de_teste w
        LEFT JOIN public.usuarios u ON u.tenant_id = w.tenant_id
        AND u.id = w.cadastrado_por
      WHERE
        w.tenant_id = ${tenantId}::UUID
    `;

    return linha ?? null;
  });
}

/**
 * Só o número, para a entrada do webhook (uma leitura curta por mensagem).
 *
 * @param {string} tenantId
 * @returns {Promise<string | null>}
 */
export function lerSoONumeroDeTeste(tenantId) {
  return getTenantClient(tenantId, async (tx) => {
    const [linha] = await tx.$queryRaw`
      SELECT
        numero
      FROM
        modulo_atendimento.bot_whatsapp_de_teste
      WHERE
        tenant_id = ${tenantId}::UUID
    `;

    return linha?.numero ?? null;
  });
}

/**
 * Cadastra ou troca o número (um por empresa).
 *
 * @param {string} tenantId
 * @param {{ numero: string, usuarioId: string }} dados
 */
export function gravarNumeroDeTeste(tenantId, { numero, usuarioId }) {
  return getTenantClient(
    tenantId,
    (tx) =>
      tx.$executeRaw`
        INSERT INTO
          modulo_atendimento.bot_whatsapp_de_teste (tenant_id, numero, cadastrado_por)
        VALUES
          (${tenantId}::UUID, ${numero}, ${usuarioId}::UUID)
        ON CONFLICT (tenant_id) DO UPDATE
        SET
          numero = EXCLUDED.numero,
          cadastrado_por = EXCLUDED.cadastrado_por,
          created_at = CURRENT_TIMESTAMP
      `,
  );
}

/** @param {string} tenantId */
export function apagarNumeroDeTeste(tenantId) {
  return getTenantClient(
    tenantId,
    (tx) =>
      tx.$executeRaw`
        DELETE FROM modulo_atendimento.bot_whatsapp_de_teste
        WHERE
          tenant_id = ${tenantId}::UUID
      `,
  );
}

/**
 * As últimas respostas do bot (saída `ia`) nas conversas dos contatos do número de teste, com a
 * nota já dada (a avaliação ligada à mensagem, ou, sem ligação, a do mesmo trecho).
 *
 * @param {string} tenantId
 * @param {string[]} numeros  as formas do número (com e sem o 9º dígito)
 * @param {number} limite
 * @returns {Promise<{ id: string, conteudo: string | null, recebidaEm: Date, avaliacao: string | null }[]>}
 */
export function selecionarRespostasDoWhatsappDeTeste(tenantId, numeros, limite) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        m.id::TEXT,
        m.conteudo,
        m.created_at AS "recebidaEm",
        (
          SELECT
            a.avaliacao
          FROM
            modulo_atendimento.bot_avaliacoes_de_resposta a
          WHERE
            a.tenant_id = m.tenant_id
            AND a.origem = 'whatsapp'
            AND (
              a.mensagem_id = m.id
              OR (
                a.mensagem_id IS NULL
                AND a.trecho_da_resposta = LEFT(m.conteudo, 500)
              )
            )
          ORDER BY
            a.created_at DESC
          LIMIT
            1
        ) AS avaliacao
      FROM
        modulo_atendimento.mensagens m
        JOIN modulo_atendimento.conversas v ON v.tenant_id = m.tenant_id
        AND v.id = m.conversa_id
        JOIN modulo_atendimento.contatos_canal c ON c.tenant_id = v.tenant_id
        AND c.id = v.contato_id
      WHERE
        m.tenant_id = ${tenantId}::UUID
        AND m.direcao = 'saida'
        AND m.tipo_envio = 'ia'
        AND m.conteudo IS NOT NULL
        AND c.identificador_externo = ANY (${numeros}::TEXT[])
      ORDER BY
        m.created_at DESC
      LIMIT
        ${limite}
    `,
  );
}
