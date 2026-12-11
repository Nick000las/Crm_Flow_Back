/**
 * @file ADAPTER: as leituras próprias da API pública do CRM (C3). Toda escrita passa pelos services de sempre; aqui só se acha a pessoa e a si…
 */
import { setTimeout as esperar } from 'node:timers/promises';

import { Prisma } from '@prisma/client';

import { getTenantClient } from '#core/db/tenantClient.js';

import { TRAVA_DO_TELEFONE } from '../constants.js';
import { condicaoPessoaVisivel } from './crm-lead-read-model.js';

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
export function comTravaDoTelefone(tenantId, chave, executar) {
  return comTravaNomeada(
    tenantId,
    `${TRAVA_DO_TELEFONE.PREFIXO}:${tenantId}:${chave}`,
    TRAVA_DO_TELEFONE,
    executar,
  );
}

/**
 * A mecânica de `comTravaDoTelefone` com nome e tempos de quem chama (a segunda
 * venda, S1-B07, usa a mesma). O nome já deve levar o `tenantId`.
 *
 * @template T
 * @param {string} tenantId
 * @param {string} nome
 * @param {{ DURACAO_MS: number, INTERVALO_MS: number, TENTATIVAS: number }} tempos
 * @param {() => Promise<T>} executar
 * @returns {Promise<{ travado: true, valor: T } | { travado: false }>}
 */
export async function comTravaNomeada(tenantId, nome, tempos, executar) {
  for (let tentativa = 0; tentativa < tempos.TENTATIVAS; tentativa += 1) {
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
      { timeout: tempos.DURACAO_MS },
    );

    if (resultado.travado) {
      return /** @type {{ travado: true, valor: T }} */ (resultado);
    }

    await esperar(tempos.INTERVALO_MS);
  }

  return { travado: false };
}

/** Telefone escrito com máscara ("(11) 9999"): a busca compara pelos dígitos. */
const PADRAO_TELEFONE = /^[\d\s()+.-]*\d[\d\s()+.-]*$/;
const TELEFONE_SO_DIGITOS = Prisma.raw("regexp_replace(l.telefone, '[^0-9]', '', 'g')");

/** `%` e `_` da busca viram literais no LIKE. */
const escaparLike = (texto) => texto.replace(/[\\%_]/g, '\\$&');

/**
 * Condição de texto da busca para vínculo: nome sempre; e-mail e telefone só
 * se o papel lê o campo (`usarEmail`, `usarTelefone`), como na busca do CRM.
 *
 * @param {string} busca
 * @param {{ usarEmail: boolean, usarTelefone: boolean }} campos
 */
function condicaoDaBuscaParaVinculo(busca, { usarEmail, usarTelefone }) {
  const padrao = `%${escaparLike(busca)}%`;
  const digitos = PADRAO_TELEFONE.test(busca) ? busca.replace(/\D/g, '') : '';
  const porTelefone = digitos
    ? Prisma.sql`${TELEFONE_SO_DIGITOS} LIKE ${`%${digitos}%`}`
    : Prisma.sql`l.telefone ILIKE ${padrao}`;
  const alternativas = [
    Prisma.sql`l.nome ILIKE ${padrao}`,
    ...(usarEmail ? [Prisma.sql`l.email ILIKE ${padrao}`] : []),
    ...(usarTelefone ? [porTelefone] : []),
  ];

  return Prisma.sql`(${Prisma.join(alternativas, ' OR ')})`;
}

/**
 * Candidatas ao vínculo manual (S1-E06): pelo texto ou pelos ids. Lixeira e
 * anonimizadas ficam de fora; arquivadas entram (a situação vai junto). Pipeline
 * oculto ao papel conta como D4: a pessoa só aparece se tiver ao menos uma
 * oportunidade visível. Ordem: quem começa pela busca, depois a mais recente.
 *
 * @param {string} tenantId
 * @param {{ busca?: string, ids?: string[], limite: number, ocultos: string[], usarEmail: boolean, usarTelefone: boolean }} filtro
 * @returns {Promise<{ id: string, nome: string | null, telefone: string | null, email: string | null, arquivada: boolean, criadaEm: Date }[]>}
 */
export function buscarPessoasParaVinculoNoBanco(tenantId, filtro) {
  const { busca, ids, limite, ocultos, usarEmail, usarTelefone } = filtro;
  const visivel = ocultos.length > 0 ? condicaoPessoaVisivel(ocultos) : Prisma.sql`TRUE`;
  const criterio = ids
    ? Prisma.sql`l.id = ANY(${ids}::uuid[])`
    : condicaoDaBuscaParaVinculo(busca ?? '', { usarEmail, usarTelefone });
  const prefixo = `${escaparLike(busca ?? '')}%`;

  return getTenantClient(
    tenantId,
    (tx) =>
      tx.$queryRaw`
        SELECT
          l.id::text AS id,
          l.nome,
          l.telefone,
          l.email,
          (l.archived_at IS NOT NULL) AS arquivada,
          l.created_at AS "criadaEm"
        FROM
          modulo_crm.leads l
        WHERE
          l.tenant_id = ${tenantId}::uuid
          AND l.deleted_at IS NULL
          AND l.anonimizado_em IS NULL
          AND ${criterio}
          AND ${visivel}
        ORDER BY
          CASE
            WHEN l.nome ILIKE ${prefixo} THEN 0
            ELSE 1
          END,
          l.created_at DESC,
          l.id
        LIMIT
          ${limite}
      `,
  );
}

/**
 * S2-E05: grava a origem (link com código ou anúncio) na pessoa que ainda não tem nenhuma
 * (`origem_codigo` e `fonte_lead` nulos) e nas oportunidades dela que ainda não têm, numa transação.
 * Quem já tem origem não muda: a primeira vale. O campo "Origem do lead" (`fonte_lead`), que é uma
 * chave da lista do tenant, também é preenchido quando existe uma opção ativa equivalente
 * (`opcoes`, na ordem de preferência); sem ela, só o código fica gravado.
 *
 * @param {string} tenantId
 * @param {string} pessoaId
 * @param {{ codigo: string, detalhe: string | null, opcoes: string[] }} origem
 * @returns {Promise<boolean>} se a pessoa recebeu a origem agora
 */
export function gravarOrigemDaPessoa(tenantId, pessoaId, { codigo, detalhe, opcoes }) {
  return getTenantClient(tenantId, async (tx) => {
    const atualizadas = await tx.$queryRaw`
      UPDATE modulo_crm.leads l
      SET
        origem_codigo = ${codigo},
        origem_detalhe = ${detalhe},
        fonte_lead = (
          SELECT
            o.key
          FROM
            modulo_crm.crm_option o
          WHERE
            o.tenant_id = l.tenant_id
            AND o.kind = 'fonte_lead'
            AND o.is_active
            AND o.key = ANY (${opcoes}::TEXT[])
          ORDER BY
            array_position(${opcoes}::TEXT[], o.key)
          LIMIT
            1
        )
      WHERE
        l.tenant_id = ${tenantId}::uuid
        AND l.id = ${pessoaId}::uuid
        AND l.origem_codigo IS NULL
        AND l.fonte_lead IS NULL
        AND l.deleted_at IS NULL
        AND l.anonimizado_em IS NULL
      RETURNING
        l.id::text
    `;

    if (atualizadas.length === PRIMEIRA_LINHA) {
      return false;
    }

    await tx.$executeRaw`
      UPDATE modulo_crm.crm_deal
      SET
        origem_codigo = ${codigo},
        origem_detalhe = ${detalhe}
      WHERE
        tenant_id = ${tenantId}::uuid
        AND lead_id = ${pessoaId}::uuid
        AND origem_codigo IS NULL
        AND deleted_at IS NULL
    `;

    return true;
  });
}
