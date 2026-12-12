/**
 * @file ADAPTER: o que o atendimento lê para pontuar (S2-E06): a pessoa de uma conversa, as
 * mensagens da pessoa (texto, direção e hora), a intenção e a origem das conversas e se o bot já
 * pediu orçamento ou agendou. Só leitura, sempre pela RLS do tenant e com `tenant_id` explícito.
 * O texto sobe para o service só para virar verdadeiro ou falso e se perde ali.
 * @layer repository
 */
import { getTenantClient } from '#core/db/tenantClient.js';

/**
 * A pessoa do CRM ligada à conversa.
 *
 * @param {string} tenantId
 * @param {string} conversaId
 * @returns {Promise<string | null>}
 */
export async function lerPessoaDaConversa(tenantId, conversaId) {
  const linhas = /** @type {{ pessoaId: string | null }[]} */ (
    await getTenantClient(
      tenantId,
      (tx) => tx.$queryRaw`
        SELECT
          lead_id::TEXT AS "pessoaId"
        FROM
          modulo_atendimento.conversas
        WHERE
          tenant_id = ${tenantId}::uuid
          AND id = ${conversaId}::uuid
      `,
    )
  );

  return linhas[0]?.pessoaId ?? null;
}

/**
 * As mensagens mais recentes das conversas da pessoa (todas, de qualquer canal), da mais antiga
 * para a mais nova. Áudio entra pela transcrição.
 *
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @param {string} tenantId
 * @param {string} pessoaId
 * @param {number} limite
 * @returns {Promise<import('../sinais.js').MensagemDaConversa[]>}
 */
async function mensagensDaPessoa(tx, tenantId, pessoaId, limite) {
  const linhas = /** @type {{ direcao: string, texto: string | null, em: Date }[]} */ (
    await tx.$queryRaw`
      SELECT
        m.direcao,
        COALESCE(m.conteudo, m.transcricao) AS texto,
        m.created_at AS em
      FROM
        modulo_atendimento.mensagens m
        JOIN modulo_atendimento.conversas c ON c.tenant_id = m.tenant_id
        AND c.id = m.conversa_id
      WHERE
        m.tenant_id = ${tenantId}::uuid
        AND c.lead_id = ${pessoaId}::uuid
      ORDER BY
        m.created_at DESC
      LIMIT
        ${limite}::INT
    `
  );

  return linhas.reverse();
}

/**
 * Intenção atual (da conversa com atividade mais recente que já tem uma) e origem (anúncio vence
 * link; vale a de qualquer conversa da pessoa).
 *
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @param {string} tenantId
 * @param {string} pessoaId
 * @returns {Promise<{ intencao: string | null, origem: string | null }>}
 */
async function intencaoEOrigem(tx, tenantId, pessoaId) {
  const [linha] = /** @type {{ intencao: string | null, origem: string | null }[]} */ (
    await tx.$queryRaw`
      SELECT
        (
          SELECT
            c.intencao
          FROM
            modulo_atendimento.conversas c
          WHERE
            c.tenant_id = ${tenantId}::uuid
            AND c.lead_id = ${pessoaId}::uuid
            AND c.intencao IS NOT NULL
          ORDER BY
            c.ultima_mensagem_em DESC NULLS LAST,
            c.id
          LIMIT
            1
        ) AS intencao,
        (
          SELECT
            o.tipo
          FROM
            (
              SELECT
                c.origem ->> 'tipo' AS tipo
              FROM
                modulo_atendimento.conversas c
              WHERE
                c.tenant_id = ${tenantId}::uuid
                AND c.lead_id = ${pessoaId}::uuid
                AND c.origem ->> 'tipo' IN ('anuncio', 'link')
            ) o
          ORDER BY
            (o.tipo = 'anuncio') DESC
          LIMIT
            1
        ) AS origem
    `
  );

  return { intencao: linha?.intencao ?? null, origem: linha?.origem ?? null };
}

/**
 * O que o bot já fez de comercial nas conversas da pessoa: pediu orçamento (ferramenta de
 * orçamento chamada) e agendou (vínculo de agendamento do bot).
 *
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @param {string} tenantId
 * @param {string} pessoaId
 * @returns {Promise<{ orcamentoDoBot: boolean, agendamentoDoBot: boolean }>}
 */
async function feitosDoBot(tx, tenantId, pessoaId) {
  const [linha] = /** @type {{ orcamentoDoBot: boolean, agendamentoDoBot: boolean }[]} */ (
    await tx.$queryRaw`
      SELECT
        EXISTS (
          SELECT
            1
          FROM
            modulo_atendimento.ferramentas_chamadas f
            JOIN modulo_atendimento.conversas c ON c.tenant_id = f.tenant_id
            AND c.id = f.conversa_id
          WHERE
            f.tenant_id = ${tenantId}::uuid
            AND c.lead_id = ${pessoaId}::uuid
            AND f.ferramenta LIKE '%orcamento%'
        ) AS "orcamentoDoBot",
        EXISTS (
          SELECT
            1
          FROM
            modulo_atendimento.agendamentos_do_bot a
            JOIN modulo_atendimento.conversas c ON c.tenant_id = a.tenant_id
            AND c.id = a.conversa_id
          WHERE
            a.tenant_id = ${tenantId}::uuid
            AND c.lead_id = ${pessoaId}::uuid
        ) AS "agendamentoDoBot"
    `
  );

  return {
    orcamentoDoBot: linha?.orcamentoDoBot === true,
    agendamentoDoBot: linha?.agendamentoDoBot === true,
  };
}

/**
 * Tudo de que a nota precisa que vive no atendimento, numa transação só (leitura consistente).
 *
 * @param {string} tenantId
 * @param {string} pessoaId
 * @param {number} limiteDeMensagens
 */
export function lerFatosDaPessoa(tenantId, pessoaId, limiteDeMensagens) {
  return getTenantClient(tenantId, async (tx) => ({
    mensagens: await mensagensDaPessoa(tx, tenantId, pessoaId, limiteDeMensagens),
    ...(await intencaoEOrigem(tx, tenantId, pessoaId)),
    ...(await feitosDoBot(tx, tenantId, pessoaId)),
  }));
}
