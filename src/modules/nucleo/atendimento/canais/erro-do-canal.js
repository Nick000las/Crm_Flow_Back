/**
 * @file Erro único dos adaptadores de canal (C9): lista fechada de códigos, cada um com a sua
 * classe (`transitorio`, `definitivo`, `incerto`).
 */
import { CODIGOS_DO_CANAL } from './constants.js';

/**
 * Todo erro que sai de um adaptador de canal é um `ErroDoCanal`. Ele leva só
 * códigos: nunca texto da Meta, número de telefone ou token. A classe é a da
 * tabela do contrato e não pode ser trocada por quem lança, para a fila de
 * envio (S1-A03) confiar nela.
 *
 * @typedef {keyof typeof CODIGOS_DO_CANAL} CodigoDoCanal
 * @typedef {'transitorio' | 'definitivo' | 'incerto'} ClasseDoErro
 */

export class ErroDoCanal extends Error {
  /**
   * @param {{
   *   codigo: CodigoDoCanal,
   *   classe?: ClasseDoErro,
   *   codigoExterno?: string,
   *   tentarAposMs?: number,
   *   campo?: string,
   *   cause?: unknown,
   * }} dados
   *   `classe`, se vier, tem de ser a da tabela; `codigoExterno` é só código
   *   (ex.: `meta:131047`, `http_503`); `campo` é o caminho do campo recusado
   *   pelo `validar` (ex.: `botoes.3`), nunca o valor; `cause` não vai a log.
   */
  constructor({ codigo, classe, codigoExterno, tentarAposMs, campo, cause }) {
    if (!ehCodigoDoCanal(codigo)) {
      throw new TypeError(`Código de canal desconhecido: ${String(codigo)}`);
    }

    const classeDaTabela = CODIGOS_DO_CANAL[codigo];

    if (classe !== undefined && classe !== classeDaTabela) {
      throw new TypeError(`Classe ${String(classe)} não é a do código ${codigo}`);
    }

    const externo = codigoExterno ? ` (${codigoExterno})` : '';
    const doCampo = campo ? ` [${campo}]` : '';

    super(`Canal: ${codigo}${externo}${doCampo}`, { cause });
    this.name = 'ErroDoCanal';
    this.codigo = codigo;
    this.classe = classeDaTabela;

    if (codigoExterno) {
      this.codigoExterno = codigoExterno;
    }

    if (campo) {
      this.campo = campo;
    }

    if (Number.isFinite(tentarAposMs) && /** @type {number} */ (tentarAposMs) >= 0) {
      this.tentarAposMs = tentarAposMs;
    }
  }
}

/**
 * @param {unknown} codigo
 * @returns {codigo is CodigoDoCanal}
 */
export function ehCodigoDoCanal(codigo) {
  return typeof codigo === 'string' && Object.hasOwn(CODIGOS_DO_CANAL, codigo);
}

/**
 * Atalho para erro local, antes da rede.
 *
 * @param {CodigoDoCanal} codigo
 * @param {{ codigoExterno?: string, campo?: string }} [extras]
 */
export function erroDoCanal(codigo, extras = {}) {
  return new ErroDoCanal({ codigo, ...extras });
}
