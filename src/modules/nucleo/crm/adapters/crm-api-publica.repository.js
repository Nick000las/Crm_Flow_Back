/**
 * @file ADAPTER: as leituras próprias da API pública do CRM (C3). Toda escrita passa pelos services de sempre; aqui só se acha a pessoa e a si…
 */
import { setTimeout as esperar } from 'node:timers/promises';

import { getTenantClient } from '#core/db/tenantClient.js';

import { TRAVA_DO_TELEFONE } from '../constants.js';

/**
 * ADAPTER: as leituras próprias da API pública do CRM (C3). Toda escrita passa
 * pelos services de sempre; aqui só se acha a pessoa e a situação dela.
 */

const PRIMEIRA_LINHA = 0;

/**
 * Pessoas com a mesma chave de telefone (`dedup_telefone`, a coluna gerada por
 * `modulo_crm.chave_telefone`, migration 0020), fora da lixeira e sem as
 * anonimizadas, da mais antiga para a mais nova. Usa `idx_leads_dedup_telefone`.
 *
 * @param {string} tenantId
 * @param {string} chave  já normalizada por `chaveTelefone`
 * @returns {Promise<string[]>} ids
 */
export async function buscarPessoasPorChaveDeTelefone(tenantId, chave) {
  const linhas = await getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        l.id::text
      FROM
        modulo_crm.leads l
      WHERE
        l.tenant_id = ${tenantId}::uuid
        AND l.deleted_at IS NULL
        AND l.anonimizado_em IS NULL
        AND l.dedup_telefone = ${chave}
      ORDER BY
        l.created_at,
        l.id
    `,
  );

  return linhas.map((linha) => linha.id);
}

/**
 * A situação da pessoa, inclusive na lixeira: o que decide se ela recebe
 * marketing e se aceita escrita. Sem linha: não existe neste tenant.
 *
 * @param {string} tenantId
 * @param {string} leadId
 * @returns {Promise<{ arquivada: boolean, naLixeira: boolean, anonimizada: boolean, optOut: boolean } | undefined>}
 */
export function buscarSituacaoDaPessoa(tenantId, leadId) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      SELECT
        (archived_at IS NOT NULL) AS arquivada,
        (deleted_at IS NOT NULL) AS "naLixeira",
        (anonimizado_em IS NOT NULL) AS anonimizada,
        (marketing_opt_out_at IS NOT NULL) AS "optOut"
      FROM
        modulo_crm.leads
      WHERE
        id = ${leadId}::uuid
        AND tenant_id = ${tenantId}::uuid
    `.then((linhas) => linhas[PRIMEIRA_LINHA]),
  );
}

/**
 * Roda `executar` com a trava do telefone (`pg_try_advisory_xact_lock` por
 * tenant e chave). A trava vive numa transação própria, aberta enquanto
 * `executar` roda: a busca e a criação usam as transações de sempre (o service
 * de leads abre as dele) e já gravaram quando a trava solta, então quem entra
 * depois acha a pessoa. Quem não consegue a trava não segura conexão: solta,
 * espera e tenta de novo. Esgotadas as tentativas, devolve `{ travado: false }`.
 *
 * @template T
 * @param {string} tenantId
 * @param {string} chave  a chave do telefone (`chaveTelefone`)
 * @param {() => Promise<T>} executar
 * @returns {Promise<{ travado: true, valor: T } | { travado: false }>}
 */
export async function comTravaDoTelefone(tenantId, chave, executar) {
  const nome = `${TRAVA_DO_TELEFONE.PREFIXO}:${tenantId}:${chave}`;

  for (let tentativa = 0; tentativa < TRAVA_DO_TELEFONE.TENTATIVAS; tentativa += 1) {
    const resultado = await getTenantClient(
      tenantId,
      async (tx) => {
        const [{ travou }] = await tx.$queryRaw`
          SELECT
            pg_try_advisory_xact_lock(hashtextextended (${nome}, 0)) AS travou
        `;

        if (!travou) {
          return { travado: false };
        }

        return { travado: true, valor: await executar() };
      },
      { timeout: TRAVA_DO_TELEFONE.DURACAO_MS },
    );

    if (resultado.travado) {
      return /** @type {{ travado: true, valor: T }} */ (resultado);
    }

    await esperar(TRAVA_DO_TELEFONE.INTERVALO_MS);
  }

  return { travado: false };
}
