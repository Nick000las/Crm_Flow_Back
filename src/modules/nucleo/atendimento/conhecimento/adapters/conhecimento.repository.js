/**
 * @file Leitura da base de conhecimento do bot (FAQ, dados fixos e empresa) para o contexto C11.
 */
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';

/**
 * REPOSITORY: `modulo_atendimento.faq` e `dados_fixos` (migration 0091).
 *
 * - FAQ e dados fixos saem numa só transação do tenant (RLS + filtro `tenant_id`).
 * - Nome e fuso da empresa estão em `tenants` (fora do RLS do módulo): cliente admin, por id.
 * - `atualizadoEm` é o maior `updated_at`/`atualizado_em` entre FAQ, dados fixos, persona
 *   (migration 0098, S1-G04) e `config_bot` (inclui FAQ inativa: desativar também muda a versão;
 *   as instruções gravam em `config_bot`); as contagens entram no cálculo da versão por quem chama.
 *   `config_bot.atualizado_em` é TIMESTAMPTZ e vira TIMESTAMP como as demais.
 * - Instruções (0102) vêm de `config_bot`; sem linha, o texto é vazio.
 * - Campos marcados para coleta (0100, CFG-05) vêm de `campos_coletados`, só chave e
 *   obrigatoriedade: o recorte pelo que o CRM libera é de quem chama.
 *
 * @typedef {{
 *   empresa: { nome: string, fuso: string } | null,
 *   persona: { nomeAssistente: string, tom: string } | null,
 *   faq: { id: string, pergunta: string, resposta: string }[],
 *   dadosFixos: { id: string, rotulo: string, valor: string }[],
 *   instrucoes: string,
 *   camposMarcados: { chave: string, obrigatorio: boolean }[],
 *   atualizadoEm: string | null,
 * }} BaseDeConhecimento
 */

/**
 * @param {string} tenantId
 * @returns {Promise<{ nome: string, fuso: string } | null>}
 */
async function buscarEmpresa(tenantId) {
  const tenant = await getAdminClient().tenant.findUnique({
    where: { id: tenantId },
    select: { nome: true, fusoHorario: true },
  });

  return tenant ? { nome: tenant.nome, fuso: tenant.fusoHorario } : null;
}

/**
 * @param {string} tenantId
 * @returns {Promise<
 *   Pick<BaseDeConhecimento,
 *     'persona' | 'faq' | 'dadosFixos' | 'instrucoes' | 'camposMarcados' | 'atualizadoEm'>
 * >}
 */
function lerBaseDoTenant(tenantId) {
  return getTenantClient(tenantId, async (tx) => {
    const faq = await tx.$queryRaw`
      SELECT
        id::text,
        pergunta,
        resposta
      FROM
        modulo_atendimento.faq
      WHERE
        tenant_id = ${tenantId}::uuid
        AND ativo
      ORDER BY
        ordem,
        created_at,
        id
    `;
    const dadosFixos = await tx.$queryRaw`
      SELECT
        id::text,
        rotulo,
        valor
      FROM
        modulo_atendimento.dados_fixos
      WHERE
        tenant_id = ${tenantId}::uuid
      ORDER BY
        ordem,
        created_at,
        id
    `;
    const [persona] = await tx.$queryRaw`
      SELECT
        nome_assistente AS "nomeAssistente",
        tom
      FROM
        modulo_atendimento.persona
      WHERE
        tenant_id = ${tenantId}::uuid
    `;
    const instrucoes = await tx.$queryRaw`
      SELECT
        instrucoes
      FROM
        modulo_atendimento.config_bot
      WHERE
        tenant_id = ${tenantId}::uuid
    `;
    const camposMarcados = await tx.$queryRaw`
      SELECT
        chave,
        obrigatorio
      FROM
        modulo_atendimento.campos_coletados
      WHERE
        tenant_id = ${tenantId}::uuid
      ORDER BY
        chave
    `;
    const marca = await tx.$queryRaw`
      SELECT
        to_char(MAX(atualizado), 'YYYY-MM-DD"T"HH24:MI:SS.US') AS atualizado_em
      FROM
        (
          SELECT
            updated_at AS atualizado
          FROM
            modulo_atendimento.faq
          WHERE
            tenant_id = ${tenantId}::uuid
          UNION ALL
          SELECT
            updated_at
          FROM
            modulo_atendimento.dados_fixos
          WHERE
            tenant_id = ${tenantId}::uuid
          UNION ALL
          SELECT
            atualizado_em
          FROM
            modulo_atendimento.persona
          WHERE
            tenant_id = ${tenantId}::uuid
          UNION ALL
          SELECT
            atualizado_em::timestamp
          FROM
            modulo_atendimento.config_bot
          WHERE
            tenant_id = ${tenantId}::uuid
        ) fontes
    `;

    return {
      persona: /** @type {BaseDeConhecimento['persona']} */ (persona ?? null),
      faq: /** @type {BaseDeConhecimento['faq']} */ (faq),
      dadosFixos: /** @type {BaseDeConhecimento['dadosFixos']} */ (dadosFixos),
      instrucoes: /** @type {{ instrucoes: string }[]} */ (instrucoes)[0]?.instrucoes ?? '',
      camposMarcados: /** @type {BaseDeConhecimento['camposMarcados']} */ (camposMarcados),
      atualizadoEm: /** @type {string | null} */ (marca[0]?.atualizado_em ?? null),
    };
  });
}

/**
 * Tudo que o contexto lê do banco, em paralelo (uma ida por conexão).
 *
 * @param {string} tenantId
 * @returns {Promise<BaseDeConhecimento>}
 */
export async function lerBaseDeConhecimento(tenantId) {
  const [empresa, base] = await Promise.all([buscarEmpresa(tenantId), lerBaseDoTenant(tenantId)]);

  return { empresa, ...base };
}
