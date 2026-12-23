/**
 * @file Redação única de log e monitoramento: tira telefone, e-mail, documento, conteúdo de
 * mensagem, token e cabeçalho de textos, objetos e erros.
 */
import { Buffer } from 'node:buffer';

import {
  CAMPOS_PESSOAIS,
  CAMPOS_SECRETOS,
  LIMITES_DO_LOG,
  OCULTO,
  PARAMETRO_OCULTO,
  TROCAS,
} from './constants.js';

/** @param {string} texto */
export function redigirTexto(texto) {
  // Corta antes das trocas: texto enorme não pode prender o processo no regex.
  return TROCAS.reduce(
    (atual, [padrao, troca]) => atual.replace(padrao, troca),
    texto.slice(0, LIMITES_DO_LOG.TEXTO),
  );
}

/** Decodifica como a query string (`+` é espaço); `%` malformado fica como veio. @param {string} texto */
function decodificar(texto) {
  try {
    return decodeURIComponent(texto.replaceAll('+', ' '));
  } catch {
    return texto;
  }
}

/** O pedaço da URL, ou `[oculto]` se tiver dado pessoal, codificado ou não. @param {string} pedaco */
function redigirPedaco(pedaco) {
  const decodificado = decodificar(pedaco);

  return redigirTexto(decodificado) === decodificado ? redigirTexto(pedaco) : OCULTO;
}

/** @param {string} parametro `nome=valor`, como veio na URL */
function redigirParametro(parametro) {
  const [nome, ...valor] = parametro.split('=');

  if (valor.length === 0) {
    return redigirPedaco(nome);
  }

  return `${redigirPedaco(nome)}=${
    PARAMETRO_OCULTO.test(decodificar(nome)) ? OCULTO : redigirPedaco(valor.join('='))
  }`;
}

/**
 * Redige cada pedaço do caminho e cada parâmetro em separado: na URL inteira, o padrão de e-mail
 * leva junto o caminho e os outros parâmetros (`/`, `?`, `&` e `=` valem antes do `@`).
 *
 * @param {string} url
 */
export function redigirUrl(url) {
  const inicioDaQuery = url.indexOf('?');
  const caminho = inicioDaQuery === -1 ? url : url.slice(0, inicioDaQuery);
  const caminhoRedigido = caminho.split('/').map(redigirPedaco).join('/');

  if (inicioDaQuery === -1) {
    return caminhoRedigido;
  }

  const query = url.slice(inicioDaQuery + 1);

  return `${caminhoRedigido}?${query.split('&').map(redigirParametro).join('&')}`;
}

/** @param {string} campo @param {unknown} valor */
function campoOculto(campo, valor) {
  if (valor === null || valor === undefined || typeof valor === 'boolean') {
    return false;
  }

  return CAMPOS_PESSOAIS.test(campo) || (typeof valor !== 'number' && CAMPOS_SECRETOS.test(campo));
}

/**
 * Cópia do valor sem segredo nem dado pessoal, pelo nome do campo e pelo texto.
 *
 * @param {unknown} valor
 * @param {number} [nivel]
 * @returns {unknown}
 */
export function redigirValor(valor, nivel = 0) {
  if (typeof valor === 'string') {
    return redigirTexto(valor);
  }

  if (valor === null || typeof valor !== 'object' || valor instanceof Date) {
    return valor;
  }

  if (valor instanceof Error) {
    return redigirErro(valor);
  }

  // O nível também encerra referência circular.
  if (Buffer.isBuffer(valor) || nivel >= LIMITES_DO_LOG.PROFUNDIDADE) {
    return '[omitido]';
  }

  if (Array.isArray(valor)) {
    return valor.slice(0, LIMITES_DO_LOG.ITENS).map((item) => redigirValor(item, nivel + 1));
  }

  return Object.fromEntries(
    Object.entries(valor).map(([campo, item]) => [
      campo,
      campoOculto(campo, item) ? OCULTO : redigirValor(item, nivel + 1),
    ]),
  );
}

/** A mensagem de um erro de validação repete o valor recebido: ficam só campo e código. */
function mensagemDoErro(erro) {
  if (erro.name === 'ZodError' && Array.isArray(erro.issues)) {
    return erro.issues
      .slice(0, LIMITES_DO_LOG.ITENS)
      .map(({ path, code }) => `${path?.join('.') || '_form'}: ${code}`)
      .join('; ');
  }

  return redigirTexto(String(erro.message ?? ''));
}

/**
 * Só o que ajuda a achar a falha: tipo, mensagem redigida, código, pilha e causa. O resto do
 * erro fica de fora (o ioredis guarda os argumentos do comando; o SMTP, os destinatários).
 *
 * @param {unknown} erro
 * @param {number} [nivel]
 */
export function redigirErro(erro, nivel = 0) {
  if (!(erro instanceof Error)) {
    return { type: 'Erro', message: redigirTexto(String(erro)), stack: '' };
  }

  const { code, statusCode, cause, errors } = /** @type {any} */ (erro);
  const type = String(erro.name || 'Error');
  const message = mensagemDoErro(erro);
  const quadros = String(erro.stack ?? '')
    .split('\n')
    .filter((linha) => /^\s+at /.test(linha))
    .map(redigirTexto);
  const causas = [cause, ...(Array.isArray(errors) ? errors : [])].filter(
    (item) => item instanceof Error,
  );

  return {
    type,
    message,
    ...(typeof code === 'string' && { code: redigirTexto(code) }),
    ...(Number.isInteger(statusCode) && { statusCode }),
    stack: [`${type}: ${message}`, ...quadros].join('\n'),
    ...(causas.length > 0 &&
      nivel < LIMITES_DO_LOG.CAUSAS && {
        causas: causas
          .slice(0, LIMITES_DO_LOG.CAUSAS)
          .map((causa) => redigirErro(causa, nivel + 1)),
      }),
  };
}

/** O erro como texto de várias linhas, para o console. @param {unknown} erro */
export function textoDoErro(erro) {
  const escrever = ({ stack, message, code, causas = [] }) =>
    [
      (stack || message) + (code ? `\n    código: ${code}` : ''),
      ...causas.map((causa) => `Causa: ${escrever(causa)}`),
    ].join('\n');

  return escrever(/** @type {any} */ (redigirErro(erro)));
}
