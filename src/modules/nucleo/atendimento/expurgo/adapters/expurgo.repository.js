/**
 * @file ADAPTER: configuração do expurgo (`config_expurgo`) e histórico das rodadas
 * (`expurgo_execucoes`, só contagens), migration 0216. Tudo pelo tenant (RLS); só o prazo sugerido a
 * quem nunca configurou vem de `public.tenants` (metadado da plataforma).
 */
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';

import {
  AUDITORIA_DO_EXPURGO,
  LIMITE_DAS_EXECUCOES,
  TAMANHO_DO_CODIGO_DE_ERRO,
} from '../constants.js';

/**
 * @typedef {{ mesesConversa: number, mesesMidia: number }} Prazos
 * @typedef {Prazos & {
 *   ligado: boolean, simuladaEm: Date | null, simuladaMesesConversa: number | null,
 *   simuladaMesesMidia: number | null,
 * }} ConfigDoExpurgo
 * @typedef {{ conversas: number, mensagens: number, midias: number, contatos: number }} Contagens
 */

/**
 * @param {string} tenantId
 * @returns {Promise<ConfigDoExpurgo | null>} `null`: nunca configurado (desligado)
 */
export function lerConfig(tenantId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      SELECT
        ligado,
        meses_conversa AS "mesesConversa",
        meses_midia AS "mesesMidia",
        simulada_em AS "simuladaEm",
        simulada_meses_conversa AS "simuladaMesesConversa",
        simulada_meses_midia AS "simuladaMesesMidia"
      FROM
        modulo_atendimento.config_expurgo
      WHERE
        tenant_id = ${tenantId}::uuid
    `;

    return /** @type {ConfigDoExpurgo[]} */ (linhas)[0] ?? null;
  });
}

/**
 * `tenants.retencao_conversa_meses`, o prazo que a plataforma sugere a quem nunca configurou.
 *
 * @param {string} tenantId
 * @returns {Promise<number | null>}
 */
export async function lerPrazoSugerido(tenantId) {
  const tenant = await getAdminClient().tenant.findUnique({
    where: { id: tenantId },
    select: { retencaoConversaMeses: true },
  });

  return tenant?.retencaoConversaMeses ?? null;
}

/**
 * Guarda os prazos da última simulação. Sem configuração, cria a linha desligada.
 *
 * @param {string} tenantId
 * @param {Prazos & { padrao: number }} simulacao
 */
export function gravarSimulacao(tenantId, { mesesConversa, mesesMidia, padrao }) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$executeRaw`
      INSERT INTO
        modulo_atendimento.config_expurgo (
          tenant_id,
          meses_conversa,
          meses_midia,
          simulada_em,
          simulada_meses_conversa,
          simulada_meses_midia
        )
      VALUES
        (
          ${tenantId}::uuid,
          ${padrao}::int,
          ${padrao}::int,
          CURRENT_TIMESTAMP,
          ${mesesConversa}::int,
          ${mesesMidia}::int
        )
      ON CONFLICT (tenant_id) DO UPDATE
      SET
        simulada_em = EXCLUDED.simulada_em,
        simulada_meses_conversa = EXCLUDED.simulada_meses_conversa,
        simulada_meses_midia = EXCLUDED.simulada_meses_midia,
        updated_at = CURRENT_TIMESTAMP
    `,
  );
}

/**
 * Grava a configuração e a auditoria na mesma transação, com a linha travada. `podeGravar` recebe o
 * que está valendo e decide (a regra é do service): `false` não grava nada.
 *
 * @param {string} tenantId
 * @param {Prazos & { ligado: boolean, usuarioId: string }} nova
 * @param {(atual: ConfigDoExpurgo | null) => boolean} podeGravar
 * @returns {Promise<boolean>} se gravou
 */
export function gravarConfig(tenantId, nova, podeGravar) {
  const { ligado, mesesConversa, mesesMidia, usuarioId } = nova;

  return getTenantClient(tenantId, async (tx) => {
    const [atual] = /** @type {ConfigDoExpurgo[]} */ (
      await tx.$queryRaw`
        SELECT
          ligado,
          meses_conversa AS "mesesConversa",
          meses_midia AS "mesesMidia",
          simulada_em AS "simuladaEm",
          simulada_meses_conversa AS "simuladaMesesConversa",
          simulada_meses_midia AS "simuladaMesesMidia"
        FROM
          modulo_atendimento.config_expurgo
        WHERE
          tenant_id = ${tenantId}::uuid
        FOR UPDATE
      `
    );

    if (!podeGravar(atual ?? null)) {
      return false;
    }

    await tx.$executeRaw`
      INSERT INTO
        modulo_atendimento.config_expurgo (tenant_id, ligado, meses_conversa, meses_midia, atualizado_por)
      VALUES
        (${tenantId}::uuid, ${ligado}, ${mesesConversa}::int, ${mesesMidia}::int, ${usuarioId}::uuid)
      ON CONFLICT (tenant_id) DO UPDATE
      SET
        ligado = EXCLUDED.ligado,
        meses_conversa = EXCLUDED.meses_conversa,
        meses_midia = EXCLUDED.meses_midia,
        atualizado_por = EXCLUDED.atualizado_por,
        updated_at = CURRENT_TIMESTAMP
    `;

    await tx.$executeRaw`
      INSERT INTO
        audit_log (tenant_id, usuario_id, acao, entidade, entidade_id, detalhes)
      VALUES
        (${tenantId}::uuid, ${usuarioId}::uuid, ${AUDITORIA_DO_EXPURGO.ACAO}, ${AUDITORIA_DO_EXPURGO.ENTIDADE}, NULL, ${JSON.stringify({ ligado, mesesConversa, mesesMidia })}::jsonb)
    `;

    return true;
  });
}

/**
 * @param {string} tenantId
 * @param {Prazos & Contagens & { erroCodigo: string | null, iniciadaEm: Date }} execucao
 */
export function registrarExecucao(tenantId, execucao) {
  const { mesesConversa, mesesMidia, conversas, mensagens, midias, contatos } = execucao;
  const erroCodigo = execucao.erroCodigo?.slice(0, TAMANHO_DO_CODIGO_DE_ERRO) ?? null;

  return getTenantClient(
    tenantId,
    (tx) => tx.$executeRaw`
      INSERT INTO
        modulo_atendimento.expurgo_execucoes (
          tenant_id,
          meses_conversa,
          meses_midia,
          conversas,
          mensagens,
          midias,
          contatos,
          erro_codigo,
          iniciada_em
        )
      VALUES
        (
          ${tenantId}::uuid,
          ${mesesConversa}::int,
          ${mesesMidia}::int,
          ${conversas}::int,
          ${mensagens}::int,
          ${midias}::int,
          ${contatos}::int,
          ${erroCodigo},
          ${execucao.iniciadaEm.toISOString()}::timestamptz
        )
    `,
  );
}

/**
 * As últimas rodadas, da mais nova para a mais antiga.
 *
 * @param {string} tenantId
 * @returns {Promise<any[]>}
 */
export function listarExecucoes(tenantId) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        id::text AS id,
        meses_conversa AS "mesesConversa",
        meses_midia AS "mesesMidia",
        conversas,
        mensagens,
        midias,
        contatos,
        erro_codigo AS "erroCodigo",
        iniciada_em AS "iniciadaEm",
        concluida_em AS "concluidaEm"
      FROM
        modulo_atendimento.expurgo_execucoes
      WHERE
        tenant_id = ${tenantId}::uuid
      ORDER BY
        concluida_em DESC,
        id DESC
      LIMIT
        ${LIMITE_DAS_EXECUCOES}
    `,
  );
}
