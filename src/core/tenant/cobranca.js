/**
 * @file Pagamento manual do tenant (M1 da sprint de negócio): o MASTER lança e lê tudo; o DONO
 * lê os do próprio tenant, sem a observação interna nem o autor.
 */
import { Prisma } from '@prisma/client';

import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { AppError } from '#core/errors/app-error.js';
import { notificarPagamentoRecebido } from '#core/tenant/pagamento-recebido.js';
import { travarTenantOuFalhar } from '#core/tenant/tenant-existente.js';
import { HTTP_STATUS, ORIGEM_COBRANCA } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

/**
 * Decisões do dono (10/12): o pagamento manual é uma linha de `cobrancas`
 * (`origem = 'manual'`, `status = 'paga'`) com forma de uma lista fixa,
 * data do pagamento, vencimento próprio e observação interna. O tenant lê
 * a linha pelo papel `app_tenant`, que não tem GRANT em `observacao` nem
 * em `registrado_por` (migration 0105): a leitura do tenant nunca as pede.
 *
 * As datas circulam como `AAAA-MM-DD` (dia de calendário, sem fuso).
 */

const STATUS_PAGA = 'paga';

/**
 * @typedef {object} PagamentoDoTenant
 * @property {string} id
 * @property {number} valorCentavos
 * @property {string} status
 * @property {string} origem
 * @property {string | null} forma
 * @property {string | null} pagoEm
 * @property {string} vencimento
 * @property {Date} criadoEm
 */

/**
 * @typedef {PagamentoDoTenant & { observacao: string | null, registradoPor: string | null }}
 *   PagamentoAdmin
 */

/** As colunas que o painel (MASTER) lê de uma cobrança. */
const COLUNAS_ADMIN = Prisma.sql`
  id::text,
  valor_centavos AS "valorCentavos",
  status,
  origem,
  forma,
  to_char(pago_em, 'YYYY-MM-DD') AS "pagoEm",
  to_char(vencimento, 'YYYY-MM-DD') AS vencimento,
  created_at AS "criadoEm",
  observacao,
  registrado_por::text AS "registradoPor"
`;

/**
 * Lança um pagamento manual. 404 se o tenant não existe.
 *
 * Possível duplicado (ajuste do M1, dono em 10/12): um pagamento `paga` do
 * mesmo tenant, com o mesmo vencimento e o mesmo valor, já existe → 409
 * `DUPLICATE_WARNING` com os existentes em `details.duplicados`; com
 * `ignorarDuplicados` (o MASTER confirmou), grava. A linha do tenant fica
 * travada na transação: o clique duplo entra em fila e o segundo vê o
 * primeiro.
 *
 * @param {string} tenantId
 * @param {{ valorCentavos: number, pagoEm: string, vencimento: string, forma: string,
 *   observacao?: string, ignorarDuplicados?: boolean, autorId: string }} pagamento
 * @returns {Promise<PagamentoAdmin>}
 */
export async function registrarPagamentoManual(tenantId, pagamento) {
  const registrado = await getAdminClient().$transaction(async (tx) => {
    await travarTenantOuFalhar(tx, tenantId);

    if (!pagamento.ignorarDuplicados) {
      await garantirSemDuplicado(tx, tenantId, pagamento);
    }

    const [linha] = await tx.$queryRaw`
      INSERT INTO
        public.cobrancas (
          tenant_id,
          valor_centavos,
          status,
          origem,
          forma,
          vencimento,
          pago_em,
          observacao,
          registrado_por
        )
      VALUES
        (
          ${tenantId}::uuid,
          ${pagamento.valorCentavos},
          ${STATUS_PAGA},
          ${ORIGEM_COBRANCA.MANUAL},
          ${pagamento.forma},
          ${pagamento.vencimento}::date,
          ${pagamento.pagoEm}::date,
          ${pagamento.observacao ?? null},
          ${pagamento.autorId}::uuid
        )
      RETURNING
        ${COLUNAS_ADMIN}
    `;

    return linha;
  });

  // O pagamento já está gravado: avisar os módulos nunca o desfaz nem vira erro para quem lançou
  // (o job dos módulos refaz o que faltar).
  try {
    const [recebido] = await listarPagamentosRecebidos({ id: registrado.id });

    await notificarPagamentoRecebido(recebido);
  } catch (erro) {
    console.error(`[pagamento] ${registrado.id} não foi entregue aos módulos: ${erro?.code ?? erro?.name}`);
  }

  return registrado;
}

/**
 * Os pagamentos manuais já pagos, com o nome do cliente: o que o financeiro da plataforma lança
 * (M7.3). `id` pega um só; `clientes` restringe os tenants (testes).
 *
 * @param {{ id?: string, clientes?: string[] }} [filtro]
 * @returns {Promise<import('#core/types/module.js').PagamentoRecebido[]>}
 */
export function listarPagamentosRecebidos({ id, clientes } = {}) {
  return getAdminClient().$queryRaw`
    SELECT
      c.id::text,
      c.tenant_id::text AS "tenantId",
      t.nome AS "tenantNome",
      c.valor_centavos::int AS "valorCentavos",
      c.forma,
      to_char(c.pago_em, 'YYYY-MM-DD') AS "pagoEm",
      to_char(c.vencimento, 'YYYY-MM-DD') AS vencimento
    FROM
      public.cobrancas c
      JOIN public.tenants t ON t.id = c.tenant_id
    WHERE
      c.status = ${STATUS_PAGA}
      AND c.origem = ${ORIGEM_COBRANCA.MANUAL}
      AND c.pago_em IS NOT NULL
      AND (
        ${id ?? null}::uuid IS NULL
        OR c.id = ${id ?? null}::uuid
      )
      AND (
        ${clientes ?? null}::UUID[] IS NULL
        OR c.tenant_id = ANY (${clientes ?? null}::UUID[])
      )
    ORDER BY
      c.pago_em,
      c.created_at,
      c.id
  `;
}

/**
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @param {string} tenantId
 * @param {{ valorCentavos: number, vencimento: string }} pagamento
 */
async function garantirSemDuplicado(tx, tenantId, { valorCentavos, vencimento }) {
  const duplicados = await tx.$queryRaw`
    SELECT
      ${COLUNAS_ADMIN}
    FROM
      public.cobrancas
    WHERE
      tenant_id = ${tenantId}::uuid
      AND status = ${STATUS_PAGA}
      AND vencimento = ${vencimento}::date
      AND valor_centavos = ${valorCentavos}
    ORDER BY
      created_at
  `;

  if (duplicados.length > 0) {
    throw new AppError({
      statusCode: HTTP_STATUS.CONFLICT,
      code: ERROR_CODES.DUPLICATE_WARNING,
      message:
        'Já existe um pagamento com este vencimento e valor. Confirme para lançar mesmo assim.',
      details: { duplicados },
    });
  }
}

/**
 * Todas as cobranças do tenant para o painel (MASTER), do vencimento mais
 * recente ao mais antigo.
 *
 * @param {string} tenantId
 * @returns {Promise<PagamentoAdmin[]>}
 */
export function listarPagamentosAdmin(tenantId) {
  return getAdminClient().$queryRaw`
    SELECT
      ${COLUNAS_ADMIN}
    FROM
      public.cobrancas
    WHERE
      tenant_id = ${tenantId}::uuid
    ORDER BY
      vencimento DESC,
      created_at DESC
  `;
}

/**
 * As cobranças do próprio tenant, pelo RLS e pelas colunas que o papel do
 * tenant pode ler (sem observação nem autor).
 *
 * @param {string} tenantId
 * @returns {Promise<PagamentoDoTenant[]>}
 */
export function listarPagamentosDoTenant(tenantId) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        id::text,
        valor_centavos AS "valorCentavos",
        status,
        origem,
        forma,
        to_char(pago_em, 'YYYY-MM-DD') AS "pagoEm",
        to_char(vencimento, 'YYYY-MM-DD') AS vencimento,
        created_at AS "criadoEm"
      FROM
        public.cobrancas
      ORDER BY
        vencimento DESC,
        created_at DESC
    `,
  );
}
