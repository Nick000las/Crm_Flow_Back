/**
 * @file Motivo do erro de entrega em português (S1-A05, OPS-07): função pura, sem banco nem rede.
 */
import { MOTIVO_DO_ERRO_GENERICO, MOTIVOS_DO_ERRO } from './constants.js';

/**
 * Texto curto, para o atendente, do `erro_codigo` de uma mensagem de saída (código do C9, ou
 * `midia_indisponivel`).
 *
 * Usada pela resposta da rota de envio (`erroMotivo`) e pela listagem do inbox (S1-E01-back), que
 * importa esta mesma função: não duplique a tabela.
 *
 * - `null` ou `undefined` (sem erro): devolve `null`.
 * - Código desconhecido (fora da tabela ou não-texto): devolve `MOTIVO_DO_ERRO_GENERICO`.
 *
 * @param {string | null | undefined} codigo  `mensagens.erro_codigo` / `erroCodigo`
 * @returns {string | null}
 */
export function motivoDoErro(codigo) {
  if (codigo === null || codigo === undefined) {
    return null;
  }

  if (typeof codigo !== 'string' || !Object.hasOwn(MOTIVOS_DO_ERRO, codigo)) {
    return MOTIVO_DO_ERRO_GENERICO;
  }

  return MOTIVOS_DO_ERRO[codigo];
}
