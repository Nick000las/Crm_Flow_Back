/**
 * @file ADAPTER: o que o webhook de status de template (S1-F02) lê e grava.
 */
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';

/**
 * Os tenants que têm canal com esta WABA. Como `buscarCanalPorNumero`, é leitura sem tenant
 * (cliente admin): o webhook chega sem tenant. Devolve só os ids. A WABA ainda não é única no
 * banco (D-C10-4), por isso pode vir mais de um.
 *
 * @param {string} wabaId
 * @returns {Promise<string[]>}
 */
export async function tenantsDaWaba(wabaId) {
  const linhas = /** @type {{ tenantId: string }[]} */ (
    await getAdminClient().$queryRaw`
      SELECT DISTINCT
        tenant_id::text AS "tenantId"
      FROM
        modulo_atendimento.canais
      WHERE
        waba_id = ${wabaId}
    `
  );

  return linhas.map((linha) => linha.tenantId);
}

/**
 * O template do tenant pelo id da Meta, só se for de um canal desta WABA. Sem ele, diz se há um
 * envio desse nome e idioma ainda sem o id gravado (o webhook chegou antes da resposta da Meta).
 *
 * @param {string} tenantId
 * @param {{ wabaId: string, metaTemplateId: string, nome: string | null, idioma: string | null }} chave
 * @returns {Promise<{ templateId: string | null, envioEmAberto: boolean }>}
 */
export function localizarTemplate(tenantId, { wabaId, metaTemplateId, nome, idioma }) {
  return getTenantClient(tenantId, async (tx) => {
    const achados = /** @type {{ id: string }[]} */ (
      await tx.$queryRaw`
        SELECT
          t.id::text
        FROM
          modulo_atendimento.templates_canal t
          JOIN modulo_atendimento.canais k ON k.tenant_id = t.tenant_id
          AND k.id = t.canal_id
        WHERE
          t.tenant_id = ${tenantId}::uuid
          AND t.meta_template_id = ${metaTemplateId}
          AND k.waba_id = ${wabaId}
      `
    );

    if (achados[0]) {
      return { templateId: achados[0].id, envioEmAberto: false };
    }

    const abertos = /** @type {unknown[]} */ (
      await tx.$queryRaw`
        SELECT
          1
        FROM
          modulo_atendimento.templates_canal t
          JOIN modulo_atendimento.canais k ON k.tenant_id = t.tenant_id
          AND k.id = t.canal_id
        WHERE
          t.tenant_id = ${tenantId}::uuid
          AND k.waba_id = ${wabaId}
          AND t.nome = ${nome}
          AND t.idioma = ${idioma}
          AND t.estado = 'em_aprovacao'
          AND t.meta_template_id IS NULL
        LIMIT
          1
      `
    );

    return { templateId: null, envioEmAberto: abertos.length > 0 };
  });
}

/**
 * Aplica o status num único UPDATE, sem regredir: só evento mais novo que o último aplicado, ou do
 * mesmo segundo com outro estado (a ordem de chegada desempata, D-C10-6). Rascunho não muda (o
 * texto local já é outro), nem evento anterior ao último envio. Devolve `null` se nada mudou.
 *
 * @param {string} tenantId
 * @param {string} templateId
 * @param {{ estado: string, motivo: string | null, erroExterno: string | null, eventoEm: Date,
 *   folgaMs: number }} status
 * @returns {Promise<{ id: string, nome: string, estado: string } | null>}
 */
export function aplicarStatusDaMeta(tenantId, templateId, status) {
  const { estado, motivo, erroExterno, eventoEm, folgaMs } = status;

  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {{ id: string, nome: string, estado: string }[]} */ (
      await tx.$queryRaw`
        UPDATE modulo_atendimento.templates_canal
        SET
          estado = ${estado},
          motivo_rejeicao = ${motivo},
          erro_codigo = NULL,
          erro_externo = ${erroExterno},
          evento_meta_em = ${eventoEm}::timestamptz,
          updated_at = CURRENT_TIMESTAMP
        WHERE
          tenant_id = ${tenantId}::uuid
          AND id = ${templateId}::uuid
          AND estado <> 'rascunho'
          AND (
            evento_meta_em IS NULL
            OR evento_meta_em < ${eventoEm}::timestamptz
            OR (
              evento_meta_em = ${eventoEm}::timestamptz
              AND estado <> ${estado}
            )
          )
          AND (
            enviado_em IS NULL
            OR ${eventoEm}::timestamptz >= enviado_em - (${folgaMs} * INTERVAL '1 millisecond')
          )
        RETURNING
          id::text,
          nome,
          estado
      `
    );

    return linhas[0] ?? null;
  });
}
