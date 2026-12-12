/**
 * @file Onboarding do tenant (M3 da sprint de negócio): estado de cada item a partir dos dados
 * reais, dispensa e conclusão gravada uma vez.
 */
import { cacheDel, lerComCache } from '#core/cache/cache.js';
import { getTenantClient } from '#core/db/tenantClient.js';
import { AppError } from '#core/errors/app-error.js';
import { obterApiPublica } from '#core/registry/modules.js';
import { listarModulosAtivos } from '#core/tenant/module-access.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { ITENS_ONBOARDING, montarChecklist } from './checklist.js';
import { ESTADO_ITEM, MOTIVO_CONCLUSAO, SCORE_MAXIMO } from './constants.js';

// O resumo (`/auth/me` e painel do MASTER) tolera esse atraso; a tela do
// guia (`GET /onboarding`) sempre lê na hora.
const TTL_RESUMO_SEGUNDOS = 30;
// Painel do MASTER: quantos tenants calculados ao mesmo tempo.
const TENANTS_POR_LOTE = 5;

/** @param {string} tenantId */
const chaveDoResumo = (tenantId) => `onboarding:resumo:${tenantId}`;

/**
 * @typedef {{
 *   concluido_em: Date | null, score_conclusao: number | null,
 *   motivo_conclusao: string | null, dispensado_em: Date | null,
 * }} RegistroOnboarding
 */

/**
 * O item do core: outro usuário DONO ou OPERADOR na conta (decisão do dono:
 * convite enviado já conta, mesmo sem senha). O usuário técnico do bot não.
 *
 * @param {string} tenantId
 * @returns {Promise<Record<string, boolean>>}
 */
function lerSinaisDoCore(tenantId) {
  return getTenantClient(tenantId, async (tx) => {
    const [sinais] = await tx.$queryRaw`
      SELECT
        count(*) > 1 AS usuario_convidado
      FROM
        public.usuarios
      WHERE
        tenant_id = ${tenantId}::uuid
        AND ativo
        AND role IN (${ROLES.DONO}, ${ROLES.OPERADOR})
    `;

    return sinais;
  });
}

/**
 * Estado de cada item: módulo não contratado → `nao_se_aplica`; senão, o
 * sinal que o módulo dono calcula pela API pública (`sinaisDeOnboarding`).
 *
 * @param {string} tenantId
 * @returns {Promise<Record<string, string>>}
 */
async function lerEstados(tenantId) {
  const contratados = new Set(await listarModulosAtivos(tenantId));
  const modulos = new Set(
    ITENS_ONBOARDING.map((item) => item.modulo).filter((modulo) => contratados.has(modulo)),
  );
  const sinais = await lerSinaisDoCore(tenantId);

  for (const modulo of modulos) {
    Object.assign(sinais, await obterApiPublica(modulo).sinaisDeOnboarding(tenantId));
  }

  return Object.fromEntries(
    ITENS_ONBOARDING.map(({ chave, modulo }) => {
      if (modulo && !contratados.has(modulo)) {
        return [chave, ESTADO_ITEM.NAO_SE_APLICA];
      }

      if (typeof sinais[chave] !== 'boolean') {
        throw new Error(`Onboarding: o módulo "${modulo ?? 'core'}" não calculou "${chave}".`);
      }

      return [chave, sinais[chave] ? ESTADO_ITEM.FEITO : ESTADO_ITEM.PENDENTE];
    }),
  );
}

/**
 * @param {string} tenantId
 * @returns {Promise<RegistroOnboarding | undefined>}
 */
function lerRegistro(tenantId) {
  return getTenantClient(tenantId, async (tx) => {
    const [registro] = await tx.$queryRaw`
      SELECT
        concluido_em,
        score_conclusao,
        motivo_conclusao,
        dispensado_em
      FROM
        public.onboarding_tenant
      WHERE
        tenant_id = ${tenantId}::uuid
    `;

    return registro;
  });
}

/**
 * Grava a conclusão (e, se o motivo é a dispensa, a dispensa). O que já foi
 * gravado fica (`COALESCE`): a primeira conclusão vale, e a dispensa depois
 * de chegar a 100 só marca a dispensa. O trigger da 0108 garante o mesmo no
 * banco.
 *
 * @param {string} tenantId
 * @param {{ score: number, motivo: string }} conclusao
 * @returns {Promise<RegistroOnboarding>}
 */
function gravarConclusao(tenantId, { score, motivo }) {
  const dispensar = motivo === MOTIVO_CONCLUSAO.DISPENSA;

  return getTenantClient(tenantId, async (tx) => {
    const [registro] = await tx.$queryRaw`
      INSERT INTO
        public.onboarding_tenant AS o (tenant_id, concluido_em, score_conclusao, motivo_conclusao, dispensado_em)
      VALUES
        (
          ${tenantId}::uuid,
          CURRENT_TIMESTAMP,
          ${score},
          ${motivo},
          CASE
            WHEN ${dispensar} THEN CURRENT_TIMESTAMP
          END
        )
      ON CONFLICT (tenant_id) DO UPDATE
      SET
        concluido_em = COALESCE(o.concluido_em, EXCLUDED.concluido_em),
        score_conclusao = COALESCE(o.score_conclusao, EXCLUDED.score_conclusao),
        motivo_conclusao = COALESCE(o.motivo_conclusao, EXCLUDED.motivo_conclusao),
        dispensado_em = COALESCE(o.dispensado_em, EXCLUDED.dispensado_em)
      RETURNING
        concluido_em,
        score_conclusao,
        motivo_conclusao,
        dispensado_em
    `;

    return registro;
  });
}

/** @param {Date | null | undefined} data */
const iso = (data) => (data ? new Date(data).toISOString() : null);

/**
 * @param {ReturnType<typeof montarChecklist>} checklist
 * @param {RegistroOnboarding | undefined} registro
 */
function formatar(checklist, registro) {
  const dispensadoEm = iso(registro?.dispensado_em);

  return {
    ...checklist,
    podeDispensar: checklist.obrigatoriosFeitos && !dispensadoEm,
    oculto: Boolean(dispensadoEm),
    dispensadoEm,
    conclusao: registro?.concluido_em
      ? {
          concluidoEm: iso(registro.concluido_em),
          score: registro.score_conclusao,
          motivo: registro.motivo_conclusao,
        }
      : null,
  };
}

/**
 * O guia do tenant, calculado na hora. Ao ver o score em 100 pela primeira
 * vez, grava a conclusão (`score_100`).
 *
 * @param {string} tenantId
 */
export async function calcularOnboarding(tenantId) {
  const checklist = montarChecklist(await lerEstados(tenantId));
  let registro = await lerRegistro(tenantId);

  if (checklist.score === SCORE_MAXIMO && !registro?.concluido_em) {
    registro = await gravarConclusao(tenantId, {
      score: SCORE_MAXIMO,
      motivo: MOTIVO_CONCLUSAO.SCORE_100,
    });

    await cacheDel(chaveDoResumo(tenantId));
  }

  return formatar(checklist, registro);
}

/**
 * O DONO esconde o guia. Só com os obrigatórios feitos (409 com as chaves
 * pendentes); a primeira dispensa grava a conclusão com o score do momento,
 * se ainda não havia. Dispensar de novo devolve o estado, sem regravar.
 *
 * @param {string} tenantId
 */
export async function dispensarOnboarding(tenantId) {
  const atual = await calcularOnboarding(tenantId);

  if (atual.oculto) {
    return atual;
  }

  if (!atual.obrigatoriosFeitos) {
    throw new AppError({
      statusCode: HTTP_STATUS.CONFLICT,
      code: ERROR_CODES.ONBOARDING_OBRIGATORIOS_PENDENTES,
      message: 'Conclua os itens obrigatórios antes de dispensar o guia',
      details: { pendentes: atual.obrigatoriosPendentes },
    });
  }

  const registro = await gravarConclusao(tenantId, {
    score: atual.score,
    motivo: MOTIVO_CONCLUSAO.DISPENSA,
  });

  await cacheDel(chaveDoResumo(tenantId));

  return formatar(atual, registro);
}

/**
 * Resumo em cache, o mesmo para o `/auth/me` e o painel do MASTER. O guia é
 * UX: se o cálculo falhar (ex.: módulo sem `sinaisDeOnboarding`), loga e
 * devolve `null`, sem derrubar a sessão do DONO nem a listagem do painel.
 * Só `GET /onboarding` propaga o erro.
 *
 * @param {string} tenantId
 * @returns {Promise<{ score: number, oculto: boolean, obrigatoriosFeitos: boolean, conclusao: ReturnType<typeof formatar>['conclusao'] } | null>}
 */
async function lerResumo(tenantId) {
  try {
    return await lerComCache(chaveDoResumo(tenantId), TTL_RESUMO_SEGUNDOS, async () => {
      const { score, oculto, obrigatoriosFeitos, conclusao } = await calcularOnboarding(tenantId);

      return { score, oculto, obrigatoriosFeitos, conclusao };
    });
  } catch (erro) {
    console.error(`[onboarding] resumo do tenant ${tenantId} falhou: ${erro.message}`);

    return null;
  }
}

/**
 * Para o `/auth/me`: só o DONO vê o guia (decisão do dono); para os outros
 * papéis, `null`.
 *
 * @param {{ tenantId: string, role: string }} ctx
 * @returns {Promise<{ score: number, oculto: boolean, obrigatoriosFeitos: boolean } | null>}
 *   `null` também se o cálculo falhou (ver `lerResumo`)
 */
export async function resumoOnboarding({ tenantId, role }) {
  if (role !== ROLES.DONO || !tenantId) {
    return null;
  }

  const resumo = await lerResumo(tenantId);

  return resumo && { score: resumo.score, oculto: resumo.oculto, obrigatoriosFeitos: resumo.obrigatoriosFeitos };
}

/**
 * Painel do MASTER: score e conclusão de cada tenant, em lotes pequenos.
 * Tenant cujo cálculo falhou vem `null`; os outros seguem.
 *
 * @param {string[]} tenantIds
 * @returns {Promise<Map<string, { score: number, conclusao: ReturnType<typeof formatar>['conclusao'] } | null>>}
 */
export async function resumosDosTenants(tenantIds) {
  const resumos = new Map();

  for (let inicio = 0; inicio < tenantIds.length; inicio += TENANTS_POR_LOTE) {
    const lote = tenantIds.slice(inicio, inicio + TENANTS_POR_LOTE);
    const lidos = await Promise.all(lote.map(lerResumo));

    lote.forEach((tenantId, posicao) => {
      const resumo = lidos[posicao];

      resumos.set(tenantId, resumo && { score: resumo.score, conclusao: resumo.conclusao });
    });
  }

  return resumos;
}
