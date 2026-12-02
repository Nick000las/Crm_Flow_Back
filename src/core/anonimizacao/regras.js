/**
 * @file Regras puras das pendências de anonimização (C4): sem banco, para testar sem mock.
 */
import { ANONIMIZACAO_PENDENTE } from './constants.js';

/**
 * Regras puras das pendências de anonimização (C4): sem banco, para testar
 * sem mock.
 */

/** Código do erro quando ele não traz `code` nem `name`. */
const CODIGO_DESCONHECIDO = 'ERRO_DESCONHECIDO';

/**
 * Segundos até a próxima tentativa depois da n-ésima falha seguida: a tabela
 * de esperas (1, 5, 15, 60 e 240 min) e, dali em diante, 6 h.
 *
 * @param {number} falhas  falhas seguidas, contando a de agora (>= 1)
 */
export function esperaDepoisDaFalha(falhas) {
  const { ESPERAS_MINUTOS, ESPERA_DEPOIS_DO_AVISO_SEGUNDOS, SEGUNDOS_POR_MINUTO } =
    ANONIMIZACAO_PENDENTE;
  const indice = Math.max(1, Math.trunc(falhas)) - 1;

  if (indice >= ESPERAS_MINUTOS.length) {
    return ESPERA_DEPOIS_DO_AVISO_SEGUNDOS;
  }

  return ESPERAS_MINUTOS[indice] * SEGUNDOS_POR_MINUTO;
}

/**
 * A gestão é avisada na falha que alcança o limite, e só se ainda não foi.
 *
 * @param {number} falhas  falhas seguidas, contando a de agora
 * @param {boolean} jaAvisada
 */
export function deveAvisar(falhas, jaAvisada) {
  return !jaAvisada && falhas >= ANONIMIZACAO_PENDENTE.FALHAS_ATE_O_AVISO;
}

/**
 * Só o código: `erro.code` quando houver, senão `erro.name`. Nunca a
 * mensagem, que pode carregar dado pessoal.
 *
 * @param {unknown} erro
 */
export function codigoDoErro(erro) {
  const { code, name } = /** @type {{ code?: unknown, name?: unknown }} */ (erro ?? {});
  const codigo = (typeof code === 'string' && code) || (typeof name === 'string' && name) || null;

  return (codigo ?? CODIGO_DESCONHECIDO).slice(0, ANONIMIZACAO_PENDENTE.MAX_CODIGO_ERRO);
}

/**
 * As contagens que o gancho devolveu, só as que são inteiros não negativos:
 * é o que vai para o `audit_log`, e nada além de número entra lá. Resposta
 * fora do contrato (`{ afetados: objeto }`) dá `null`.
 *
 * @param {unknown} resposta
 * @returns {Record<string, number> | null}
 */
export function contagensDoGancho(resposta) {
  const afetados = /** @type {{ afetados?: unknown }} */ (resposta ?? {}).afetados;

  if (!afetados || typeof afetados !== 'object' || Array.isArray(afetados)) {
    return null;
  }

  /** @type {Record<string, number>} */
  const contagens = {};

  for (const [chave, valor] of Object.entries(afetados)) {
    if (Number.isInteger(valor) && /** @type {number} */ (valor) >= 0) {
      contagens[chave] = /** @type {number} */ (valor);
    }
  }

  return contagens;
}
