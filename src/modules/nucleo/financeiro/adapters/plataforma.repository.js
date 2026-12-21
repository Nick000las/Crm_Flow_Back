/**
 * @file Persistência do financeiro da plataforma (M7.3): o pagamento de um cliente vira um
 * lançamento a receber já quitado, uma vez só (`origem_externa`).
 */
import { getTenantClient } from '#core/db/tenantClient.js';

import { CONTA_DA_PLATAFORMA, LIMITES } from '../constants.js';

/**
 * Grava os pagamentos que ainda não viraram lançamento: um a receber de categoria `categoriaChave`
 * (a descrição e a contraparte levam o nome do cliente), com uma baixa do valor inteiro na data do
 * pagamento, na conta da plataforma. A conta é achada pela chave (o DONO pode renomeá-la); uma
 * conta de mesmo nome criada à mão é adotada; se não existe, é criada. Tudo numa transação:
 * repetir não duplica, e uma falha não deixa lançamento sem baixa.
 *
 * @param {string} tenantId
 * @param {import('#core/types/module.js').PagamentoRecebido[]} pagamentos
 * @param {{ categoriaChave: string, formas: Record<string, string> }} regras
 * @returns {Promise<number>} quantos lançamentos foram criados
 */
export function lancarPagamentos(tenantId, pagamentos, { categoriaChave, formas }) {
  return getTenantClient(tenantId, async (tx) => {
    const [categoria] = await tx.$queryRaw`
      SELECT
        id
      FROM
        modulo_financeiro.fin_categoria
      WHERE
        tenant_id = ${tenantId}::uuid
        AND chave_padrao = ${categoriaChave}
    `;

    if (!categoria) {
      throw new Error(`Categoria padrão "${categoriaChave}" ausente: rode o reconcile do financeiro`);
    }

    await tx.$executeRaw`
      UPDATE modulo_financeiro.fin_conta
      SET
        chave = ${CONTA_DA_PLATAFORMA.chave}
      WHERE
        tenant_id = ${tenantId}::uuid
        AND chave IS NULL
        AND arquivada_em IS NULL
        AND lower(btrim(nome)) = lower(${CONTA_DA_PLATAFORMA.nome})
        AND NOT EXISTS (
          SELECT
            1
          FROM
            modulo_financeiro.fin_conta outra
          WHERE
            outra.tenant_id = ${tenantId}::uuid
            AND outra.chave = ${CONTA_DA_PLATAFORMA.chave}
        )
    `;

    await tx.$executeRaw`
      INSERT INTO
        modulo_financeiro.fin_conta (tenant_id, nome, chave)
      VALUES
        (${tenantId}::uuid, ${CONTA_DA_PLATAFORMA.nome}, ${CONTA_DA_PLATAFORMA.chave})
      ON CONFLICT DO NOTHING
    `;

    const [conta] = await tx.$queryRaw`
      SELECT
        id,
        arquivada_em
      FROM
        modulo_financeiro.fin_conta
      WHERE
        tenant_id = ${tenantId}::uuid
        AND chave = ${CONTA_DA_PLATAFORMA.chave}
    `;

    if (!conta) {
      throw new Error(`Não foi possível criar a conta "${CONTA_DA_PLATAFORMA.nome}"`);
    }

    // A conta arquivada não recebe (como na API): o DONO a reativa.
    if (conta.arquivada_em) {
      throw new Error(`A conta "${CONTA_DA_PLATAFORMA.nome}" está arquivada: reative-a`);
    }

    // Só o que ainda não virou lançamento: o job lê o histórico inteiro a cada rodada.
    const jaLancados = new Set(
      (
        await tx.$queryRaw`
          SELECT
            origem_externa
          FROM
            modulo_financeiro.fin_lancamento
          WHERE
            tenant_id = ${tenantId}::uuid
            AND origem_externa = ANY (${pagamentos.map((pagamento) => `${CONTA_DA_PLATAFORMA.origem}:${pagamento.id}`)}::TEXT[])
        `
      ).map((linha) => linha.origem_externa),
    );
    let criados = 0;

    for (const pagamento of pagamentos.filter(
      (item) => !jaLancados.has(`${CONTA_DA_PLATAFORMA.origem}:${item.id}`),
    )) {
      const origem = `${CONTA_DA_PLATAFORMA.origem}:${pagamento.id}`;
      const nome = pagamento.tenantNome.trim() || CONTA_DA_PLATAFORMA.semNome;
      const descricao = Array.from(`${CONTA_DA_PLATAFORMA.descricao} — ${nome}`)
        .slice(0, LIMITES.DESCRICAO)
        .join('');
      const [lancamento] = await tx.$queryRaw`
        INSERT INTO
          modulo_financeiro.fin_lancamento (
            tenant_id,
            natureza,
            descricao,
            valor_centavos,
            vencimento,
            categoria_id,
            contraparte,
            origem_externa
          )
        VALUES
          (
            ${tenantId}::uuid,
            'receber',
            ${descricao},
            ${pagamento.valorCentavos},
            ${pagamento.vencimento}::date,
            ${categoria.id}::uuid,
            ${Array.from(nome).slice(0, LIMITES.CONTRAPARTE).join('')},
            ${origem}
          )
        ON CONFLICT (tenant_id, origem_externa) DO NOTHING
        RETURNING
          id
      `;

      if (lancamento) {
        await tx.$executeRaw`
          INSERT INTO
            modulo_financeiro.fin_baixa (tenant_id, lancamento_id, conta_id, chave, forma, valor_centavos, data)
          VALUES
            (
              ${tenantId}::uuid,
              ${lancamento.id}::uuid,
              ${conta.id}::uuid,
              md5(${`baixa:${origem}`})::uuid,
              ${formas[pagamento.forma] ?? 'outro'},
              ${pagamento.valorCentavos},
              ${pagamento.pagoEm}::date
            )
        `;

        criados += 1;
      }
    }

    return criados;
  });
}
