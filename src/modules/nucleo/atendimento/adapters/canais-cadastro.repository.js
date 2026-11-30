import { getTenantClient } from '#core/db/tenantClient.js';
import { TIPOS_DE_CANAL } from '../constants.js';

/**
 * ADAPTER: cadastro de canais (`modulo_atendimento.canais`), sempre dentro do
 * tenant (RLS). O token cifrado nunca sai daqui: só o `tokenConfigurado`.
 * `phone_number_id` é único no banco inteiro (0070).
 *
 * @typedef {{
 *   id: string, tipo: string, nome: string, numeroExibicao: string | null,
 *   phoneNumberId: string, wabaId: string | null, estado: string,
 *   tokenConfigurado: boolean, criadoEm: Date, atualizadoEm: Date,
 * }} CanalDoCadastro
 */

/** As colunas devolvidas ao cadastro, sem o token. */
const COLUNAS = `
  id::text, tipo, nome, numero_exibicao AS "numeroExibicao",
  phone_number_id AS "phoneNumberId", waba_id AS "wabaId", estado,
  (token_cifrado IS NOT NULL) AS "tokenConfigurado",
  created_at AS "criadoEm", updated_at AS "atualizadoEm"`;

/** Campo da API → coluna, só do que o PUT pode mudar. */
const COLUNAS_EDITAVEIS = Object.freeze({
  nome: 'nome',
  phoneNumberId: 'phone_number_id',
  numeroExibicao: 'numero_exibicao',
  wabaId: 'waba_id',
  tokenCifrado: 'token_cifrado',
  estado: 'estado',
});

/** `$1` é o tenant e `$2` o canal; os valores a mudar começam em `$3`. */
const PRIMEIRO_PARAMETRO_DE_VALOR = 3;

/**
 * @param {string} tenantId
 * @returns {Promise<CanalDoCadastro[]>}
 */
export function listarCanais(tenantId) {
  return getTenantClient(
    tenantId,
    async (tx) =>
      /** @type {CanalDoCadastro[]} */ (
        await tx.$queryRawUnsafe(
          `SELECT ${COLUNAS} FROM modulo_atendimento.canais
           WHERE tenant_id = $1::uuid ORDER BY created_at, id`,
          tenantId,
        )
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
      await tx.$queryRawUnsafe(
        `SELECT ${COLUNAS} FROM modulo_atendimento.canais
         WHERE tenant_id = $1::uuid AND id = $2::uuid`,
        tenantId,
        canalId,
      )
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
      await tx.$queryRawUnsafe(
        `INSERT INTO modulo_atendimento.canais
           (tenant_id, tipo, nome, numero_exibicao, phone_number_id, waba_id, token_cifrado, estado)
         VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8)
         RETURNING ${COLUNAS}`,
        tenantId,
        TIPOS_DE_CANAL.WHATSAPP,
        dados.nome,
        dados.numeroExibicao,
        dados.phoneNumberId,
        dados.wabaId,
        dados.tokenCifrado,
        dados.estado,
      )
    );
    return linhas[0];
  });
}

/**
 * Cada campo só muda se a chave existir em `mudancas`; `tokenCifrado: null`
 * apaga o token. Os nomes das colunas vêm da tabela fixa acima, nunca da
 * requisição.
 *
 * @param {string} tenantId
 * @param {string} canalId
 * @param {Partial<{
 *   nome: string, phoneNumberId: string, numeroExibicao: string | null,
 *   wabaId: string | null, tokenCifrado: string | null, estado: string,
 * }>} mudancas
 * @returns {Promise<CanalDoCadastro | null>}
 */
export function atualizarCanal(tenantId, canalId, mudancas) {
  const chaves = /** @type {(keyof typeof COLUNAS_EDITAVEIS)[]} */ (
    Object.keys(mudancas).filter((chave) => chave in COLUNAS_EDITAVEIS)
  );
  const sets = chaves.map(
    (chave, indice) => `${COLUNAS_EDITAVEIS[chave]} = $${indice + PRIMEIRO_PARAMETRO_DE_VALOR}`,
  );
  const valores = chaves.map((chave) => mudancas[chave]);

  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {CanalDoCadastro[]} */ (
      await tx.$queryRawUnsafe(
        `UPDATE modulo_atendimento.canais
         SET ${[...sets, 'updated_at = CURRENT_TIMESTAMP'].join(', ')}
         WHERE tenant_id = $1::uuid AND id = $2::uuid
         RETURNING ${COLUNAS}`,
        tenantId,
        canalId,
        ...valores,
      )
    );
    return linhas[0] ?? null;
  });
}
