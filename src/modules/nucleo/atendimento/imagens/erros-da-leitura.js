/**
 * @file Classificação das falhas da leitura de imagem e de documento: o código para o log (nunca a
 * mensagem) e se vale tentar de novo.
 */
import { AppError } from '#core/errors/app-error.js';

/** @param {unknown} erro */
export function codigoDoErro(erro) {
  if (erro instanceof AppError) {
    return erro.code;
  }

  const { codigo, name } = /** @type {{ codigo?: unknown, name?: unknown }} */ (erro ?? {});

  if (typeof codigo === 'string' && codigo) {
    return codigo;
  }

  return typeof name === 'string' && name ? name : 'erro';
}

/** @param {unknown} erro */
export function ehDefinitivo(erro) {
  const { transitorio, classe } = /** @type {{ transitorio?: unknown, classe?: unknown }} */ (
    erro ?? {}
  );

  if (typeof transitorio === 'boolean') {
    return !transitorio;
  }

  return classe === 'definitivo';
}
