/**
 * @file Regras puras da impersonação (M4): estado efetivo pelo relógio, o que o DONO pode
 * aprovar e o que a sessão deixa fazer em cada rota. Sem I/O.
 */
import { AppError, erroDeValidacao } from '#core/errors/app-error.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  ESTADO_IMPERSONACAO,
  LIMITES_IMPERSONACAO,
  METODOS_DE_LEITURA,
  MODO_IMPERSONACAO,
  ROTA_BLOQUEADA_NA_IMPERSONACAO,
  ROTA_DE_LEITURA,
  rotaDeModuloSensivel,
} from './constants.js';

const VIGENTES = Object.freeze([ESTADO_IMPERSONACAO.PENDENTE, ESTADO_IMPERSONACAO.APROVADA]);
const MS_POR_SEGUNDO = 1000;

const CHAVE_LEITURA = Object.keys(ROTA_DE_LEITURA)[0];
const CHAVE_BLOQUEADA = Object.keys(ROTA_BLOQUEADA_NA_IMPERSONACAO)[0];
const CHAVE_MODULO_SENSIVEL = Object.keys(rotaDeModuloSensivel(''))[0];

/**
 * O estado gravado, ou `expirada` quando o pedido pendente ou a sessão
 * aprovada passou de `expiraEm`.
 *
 * @param {{ estado: string, expiraEm: Date }} registro
 * @param {Date} agora
 */
export function estadoEfetivo({ estado, expiraEm }, agora) {
  return VIGENTES.includes(estado) && agora.getTime() >= expiraEm.getTime()
    ? ESTADO_IMPERSONACAO.EXPIRADA
    : estado;
}

/**
 * O que o DONO aprova: o pedido, ou menos. Modo `acao` só se foi pedido;
 * duração entre o mínimo e a pedida; módulos sensíveis só entre os pedidos.
 * Sem resposta, vale o pedido.
 *
 * @param {{ modoPedido: string, duracaoPedidaMinutos: number, modulosSensiveisPedidos?: string[] }} pedido
 * @param {{ modo?: string, duracaoMinutos?: number, modulosSensiveis?: string[] }} resposta
 */
export function respostaDoDono(pedido, resposta) {
  const modo = resposta.modo ?? pedido.modoPedido;
  const duracaoMinutos = resposta.duracaoMinutos ?? pedido.duracaoPedidaMinutos;
  const pedidos = pedido.modulosSensiveisPedidos ?? [];
  const modulosSensiveis = [...new Set(resposta.modulosSensiveis ?? pedidos)];

  if (modulosSensiveis.some((moduleKey) => !pedidos.includes(moduleKey))) {
    throw erroDeValidacao('modulosSensiveis', 'O DONO só concede os módulos que foram pedidos');
  }

  if (modo === MODO_IMPERSONACAO.ACAO && pedido.modoPedido !== MODO_IMPERSONACAO.ACAO) {
    throw erroDeValidacao('modo', 'O modo aprovado não pode ser maior que o pedido');
  }

  if (
    duracaoMinutos < LIMITES_IMPERSONACAO.DURACAO_MIN_MINUTOS ||
    duracaoMinutos > pedido.duracaoPedidaMinutos
  ) {
    throw erroDeValidacao(
      'duracaoMinutos',
      `A duração aprovada vai de ${LIMITES_IMPERSONACAO.DURACAO_MIN_MINUTOS} minutos até a pedida`,
    );
  }

  return { modo, duracaoMinutos, modulosSensiveis };
}

/**
 * Código do 403 que a sessão de impersonação recebe nesta rota, ou `null`
 * se pode seguir. A rota bloqueada vale nos dois modos. A rota de módulo
 * sensível exige o módulo concedido e, concedido, só lê (decisão do dono,
 * 20/12).
 *
 * @param {{
 *   modo: string, metodo: string, config?: Record<string, unknown>, modulosSensiveis?: string[],
 * }} pedido
 * @returns {string | null}
 */
export function bloqueioNaSessao({ modo, metodo, config = {}, modulosSensiveis = [] }) {
  if (config[CHAVE_BLOQUEADA]) {
    return ERROR_CODES.IMPERSONACAO_ACAO_BLOQUEADA;
  }

  const deLeitura = METODOS_DE_LEITURA.includes(metodo) || Boolean(config[CHAVE_LEITURA]);
  const moduloSensivel = config[CHAVE_MODULO_SENSIVEL];

  if (moduloSensivel && !modulosSensiveis.includes(/** @type {string} */ (moduloSensivel))) {
    return ERROR_CODES.IMPERSONACAO_MODULO_NEGADO;
  }

  if ((moduloSensivel || modo === MODO_IMPERSONACAO.LEITURA) && !deLeitura) {
    return ERROR_CODES.IMPERSONACAO_SOMENTE_LEITURA;
  }

  return null;
}

/**
 * O 403 da sessão de suporte que não recebeu um módulo sensível, para a rota do core que serve
 * dados de vários módulos e por isso não leva a marca `rotaDeModuloSensivel`.
 */
export const erroDeModuloNegado = () =>
  new AppError({
    statusCode: HTTP_STATUS.FORBIDDEN,
    code: ERROR_CODES.IMPERSONACAO_MODULO_NEGADO,
    message: 'Esta sessão de suporte não tem acesso a este módulo',
  });

/**
 * Validade do token da sessão, em segundos: a de um access token, nunca além
 * do fim da sessão.
 *
 * @param {Date} expiraEm
 * @param {Date} agora
 */
export function segundosDoToken(expiraEm, agora) {
  const restante = Math.floor((expiraEm.getTime() - agora.getTime()) / MS_POR_SEGUNDO);

  return Math.min(LIMITES_IMPERSONACAO.TOKEN_MAX_SEGUNDOS, restante);
}
