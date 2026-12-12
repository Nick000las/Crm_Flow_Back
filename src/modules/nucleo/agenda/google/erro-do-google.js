/**
 * @file O erro tipado do provedor do Google (S2-B04): o adapter real e o fake dos testes lançam
 * só este erro, com um tipo de uma lista fechada, e o service decide o que cada tipo significa
 * (reconectar, tentar de novo, ignorar). Nunca carrega token nem corpo de resposta.
 */
import { TIPOS_DE_ERRO_DO_GOOGLE } from './constants.js';

/** Falha de uma chamada ao Google. `tipo` é de `TIPOS_DE_ERRO_DO_GOOGLE`. */
export class ErroDoGoogle extends Error {
  /**
   * @param {string} tipo
   * @param {{ status?: number | null, codigo?: string | null }} [detalhes]
   */
  constructor(tipo, detalhes = {}) {
    super(`Google: ${tipo}`);
    this.name = 'ErroDoGoogle';
    this.tipo = tipo;
    this.status = detalhes.status ?? null;
    // Código curto do Google (ex.: `invalid_grant`), nunca a mensagem inteira.
    this.codigo = detalhes.codigo ?? null;
  }
}

/** @param {unknown} erro */
export const ehErroDoGoogle = (erro) => erro instanceof ErroDoGoogle;

/** @param {unknown} erro */
export const tokenInvalido = (erro) =>
  erro instanceof ErroDoGoogle && erro.tipo === TIPOS_DE_ERRO_DO_GOOGLE.TOKEN_INVALIDO;

/** @param {unknown} erro */
export const naoEncontradoNoGoogle = (erro) =>
  erro instanceof ErroDoGoogle && erro.tipo === TIPOS_DE_ERRO_DO_GOOGLE.NAO_ENCONTRADO;

/** @param {unknown} erro */
export const jaExisteNoGoogle = (erro) =>
  erro instanceof ErroDoGoogle && erro.tipo === TIPOS_DE_ERRO_DO_GOOGLE.JA_EXISTE;

/**
 * Código curto para guardar em `ultimo_erro_codigo` (sem dado sensível).
 *
 * @param {unknown} erro
 * @returns {string}
 */
export function codigoDoErroDoGoogle(erro) {
  if (erro instanceof ErroDoGoogle) {
    return erro.status ? `${erro.tipo}_${erro.status}` : erro.tipo;
  }

  return 'erro_interno';
}
