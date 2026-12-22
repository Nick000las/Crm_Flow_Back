/**
 * @file Repositório multi-tenant de cadastro de canais (`modulo_atendimento.canais`), omitindo o token cifrado nas leituras.
 */
import { Prisma } from '@prisma/client';

import { getTenantClient } from '#core/db/tenantClient.js';

import { TIPOS_DE_CANAL } from '../constants.js';

/**
 * ADAPTER: cadastro de canais (`modulo_atendimento.canais`), sempre dentro do
 * tenant (RLS). O token cifrado nunca sai daqui: só o `tokenConfigurado`.
 * `phone_number_id` é único no banco inteiro (0070).
 *
 * @typedef {{
 *   id: string, tipo: string, nome: string, numeroExibicao: string | null,
 *   phoneNumberId: string, wabaId: string | null, filaId: string | null, estado: string,
 *   tokenConfigurado: boolean, criadoEm: Date, atualizadoEm: Date,
 * }} CanalDoCadastro
 */

/** As colunas devolvidas ao cadastro, sem o token. */
const COLUNAS = Prisma.sql`
  id::text,
  tipo,
  nome,
  numero_exibicao AS "numeroExibicao",
  phone_number_id AS "phoneNumberId",
  waba_id AS "wabaId",
  fila_id::text AS "filaId",
  estado,
  (token_cifrado IS NOT NULL) AS "tokenConfigurado",
  created_at AS "criadoEm",
  updated_at AS "atualizadoEm"
`;

/** Campo da API → fragmento SQL parametrizado, só do que o PUT pode mudar. */
const ATRIBUICOES_EDITAVEIS = Object.freeze({
  nome: (valor) => Prisma.sql`nome = ${valor}`,
  phoneNumberId: (valor) => Prisma.sql`phone_number_id = ${valor}`,
  numeroExibicao: (valor) => Prisma.sql`numero_exibicao = ${valor}`,
  wabaId: (valor) => Prisma.sql`waba_id = ${valor}`,
  tokenCifrado: (valor) => Prisma.sql`token_cifrado = ${valor}`,
  estado: (valor) => Prisma.sql`estado = ${valor}`,
  filaId: (valor) => Prisma.sql`fila_id = ${valor}::uuid`,
});

/**
 * @param {string} tenantId
 * @returns {Promise<CanalDoCadastro[]>}
 */
export function listarCanais(tenantId) {
  return getTenantClient(
    tenantId,
    async (tx) =>
      /** @type {CanalDoCadastro[]} */ (
        await tx.$queryRaw`
          SELECT
            ${COLUNAS}
          FROM
            modulo_atendimento.canais
          WHERE
            tenant_id = ${tenantId}::uuid
          ORDER BY
            created_at,
            id
        `
      ),
  );
}

/**
 * @param {string} tenantId
 * @param {string} canalId
 * @returns {Promise<CanalDoCadastro | null>}
 */
export function buscarCanal(tenantId, canalId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {CanalDoCadastro[]} */ (
      await tx.$queryRaw`
        SELECT
          ${COLUNAS}
        FROM
          modulo_atendimento.canais
        WHERE
          tenant_id = ${tenantId}::uuid
          AND id = ${canalId}::uuid
      `
    );

    return linhas[0] ?? null;
  });
}

/**
 * @param {string} tenantId
 * @param {{
 *   nome: string, phoneNumberId: string, numeroExibicao: string | null,
 *   wabaId: string | null, tokenCifrado: string | null, estado: string,
 * }} dados
 * @returns {Promise<CanalDoCadastro>}
 */
export function inserirCanal(tenantId, dados) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {CanalDoCadastro[]} */ (
      await tx.$queryRaw`
        INSERT INTO
          modulo_atendimento.canais (
            tenant_id,
            tipo,
            nome,
            numero_exibicao,
            phone_number_id,
            waba_id,
            token_cifrado,
            estado
          )
        VALUES
          (
            ${tenantId}::uuid,
            ${TIPOS_DE_CANAL.WHATSAPP},
            ${dados.nome},
            ${dados.numeroExibicao},
            ${dados.phoneNumberId},
            ${dados.wabaId},
            ${dados.tokenCifrado},
            ${dados.estado}
          )
        RETURNING
          ${COLUNAS}
      `
    );

    return linhas[0];
  });
}

/**
 * Cada campo só muda se a chave existir em `mudancas`; `tokenCifrado: null`
 * apaga o token. Os nomes das colunas vêm do mapa fixo acima, nunca da
 * requisição.
 *
 * @param {string} tenantId
 * @param {string} canalId
 * @param {Partial<{
 *   nome: string, phoneNumberId: string, numeroExibicao: string | null,
 *   wabaId: string | null, tokenCifrado: string | null, estado: string, filaId: string | null,
 * }>} mudancas
 * @returns {Promise<CanalDoCadastro | null>}
 */
export function atualizarCanal(tenantId, canalId, mudancas) {
  const chaves = /** @type {(keyof typeof ATRIBUICOES_EDITAVEIS)[]} */ (
    Object.keys(mudancas).filter((chave) => chave in ATRIBUICOES_EDITAVEIS)
  );
  const sets = [
    ...chaves.map((chave) => ATRIBUICOES_EDITAVEIS[chave](mudancas[chave])),
    Prisma.sql`updated_at = CURRENT_TIMESTAMP`,
  ];

  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {CanalDoCadastro[]} */ (
      await tx.$queryRaw`
        UPDATE modulo_atendimento.canais
        SET
          ${Prisma.join(sets, ', ')}
        WHERE
          tenant_id = ${tenantId}::uuid
          AND id = ${canalId}::uuid
        RETURNING
          ${COLUNAS}
      `
    );

    return linhas[0] ?? null;
  });
}
