/**
 * @file Confere na Meta que o token do canal enxerga o número e que o número é do WABA informado
 * (R-30, decisão A), com limite de conferências por tenant; traduz cada falha para o erro público
 * do cadastro de canais.
 * @layer service
 */
import { incrementarContador } from '#core/cache/contador-janela.js';
import { loadEnv } from '#core/config/env.js';
import { AppError } from '#core/errors/app-error.js';
import { HTTP_STATUS, TIME_UNITS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { ErroDaGraph } from '../adapters/graph-api.provider.js';
import {
  buscarNumeroNaGraph,
  listarNumerosDoWabaNaGraph,
} from '../adapters/posse-do-numero.provider.js';
import {
  CODIGO_META_TOKEN_INVALIDO,
  LIMITE_DE_CONFERENCIAS,
  MENSAGENS_DA_POSSE,
  MOTIVO_META_INDISPONIVEL,
} from '../posse/constants.js';

/**
 * Por que basta: quem tem um token que enxerga o número e o WABA dele tem acesso ao Business
 * Manager do dono. As duas leituras usam o token que o tenant informou (ou o já guardado).
 *
 * Nada vai para log: nem o token, nem o corpo da Meta, nem o nome verificado.
 */

/** @type {string | null} */
let graphUrlEmCache = null;

/** Base da Graph (`WHATSAPP_GRAPH_URL`), lida uma vez. */
function urlDaGraph() {
  graphUrlEmCache ??= loadEnv().WHATSAPP_GRAPH_URL;

  return graphUrlEmCache;
}

/**
 * 400 `CANAL_POSSE_NAO_CONFIRMADA` com a mensagem no campo que o usuário precisa corrigir.
 *
 * @param {'token' | 'wabaId' | 'phoneNumberId'} campo
 * @param {string} mensagem
 */
function erroDePosse(campo, mensagem) {
  return new AppError({
    statusCode: HTTP_STATUS.BAD_REQUEST,
    code: ERROR_CODES.CANAL_POSSE_NAO_CONFIRMADA,
    message: mensagem,
    fields: { [campo]: [mensagem] },
  });
}

/** 503 sem `cause`: o erro da rede ou da Meta não sai na resposta nem no log do handler. */
function erroMetaFora() {
  return new AppError({
    statusCode: HTTP_STATUS.SERVICE_UNAVAILABLE,
    code: ERROR_CODES.EXTERNAL_SERVICE_UNAVAILABLE,
    message: MENSAGENS_DA_POSSE.META_FORA,
    // O 503 sem `CANAL_TOKEN_KEY` tem o mesmo código: o motivo deixa a tela separar os dois.
    details: { motivo: MOTIVO_META_INDISPONIVEL },
  });
}

/**
 * Conta a conferência na janela do tenant; estourou, 429 `RATE_LIMITED` com `Retry-After`.
 *
 * @param {string} tenantId
 */
async function exigirConferenciaLiberada(tenantId) {
  const chave = `${LIMITE_DE_CONFERENCIAS.PREFIXO}${tenantId}`;
  const { total, restanteMs } = await incrementarContador(chave, LIMITE_DE_CONFERENCIAS.JANELA_MS);

  if (total <= LIMITE_DE_CONFERENCIAS.MAXIMO) {
    return;
  }

  const segundos = Math.max(1, Math.ceil(restanteMs / TIME_UNITS.MILLISECONDS_PER_SECOND));

  throw new AppError({
    statusCode: HTTP_STATUS.TOO_MANY_REQUESTS,
    code: ERROR_CODES.RATE_LIMITED,
    message: MENSAGENS_DA_POSSE.MUITAS_CONFERENCIAS,
    headers: { 'Retry-After': String(segundos) },
  });
}

/**
 * Falha da Graph → erro público. Rede, timeout, 429 e 5xx: 503. Token inválido (401 ou
 * `error.code` 190): `fields.token`. Outro 4xx: quem não enxerga é o token, no número ou no WABA.
 *
 * @param {unknown} erro
 * @param {'numero' | 'waba'} etapa
 */
function traduzirFalhaDaGraph(erro, etapa) {
  if (!(erro instanceof ErroDaGraph)) {
    return erro;
  }

  if (erro.transitorio) {
    return erroMetaFora();
  }

  const { status, codigoMeta } = erro.detalhes;

  if (status === HTTP_STATUS.UNAUTHORIZED || codigoMeta === CODIGO_META_TOKEN_INVALIDO) {
    return erroDePosse('token', MENSAGENS_DA_POSSE.TOKEN_INVALIDO);
  }

  if (etapa === 'numero') {
    return erroDePosse('token', MENSAGENS_DA_POSSE.TOKEN_NAO_ENXERGA_NUMERO);
  }

  return erroDePosse('wabaId', MENSAGENS_DA_POSSE.TOKEN_NAO_ENXERGA_WABA);
}

/**
 * Só devolve se as duas conferências passarem; senão lança (400, 429 ou 503) e quem chama não
 * grava. `numeroExibicao` é o `display_phone_number` que a Meta devolveu.
 *
 * @param {{ tenantId: string, phoneNumberId: string, wabaId: string, token: string }} pedido
 * @returns {Promise<{ numeroExibicao: string | null }>}
 */
export async function conferirPosseDoNumero({ tenantId, phoneNumberId, wabaId, token }) {
  await exigirConferenciaLiberada(tenantId);

  const graphUrl = urlDaGraph();
  let numero;

  try {
    numero = await buscarNumeroNaGraph({ graphUrl, phoneNumberId, token });
  } catch (erro) {
    throw traduzirFalhaDaGraph(erro, 'numero');
  }

  if (numero.id !== phoneNumberId) {
    throw erroDePosse('token', MENSAGENS_DA_POSSE.TOKEN_NAO_ENXERGA_NUMERO);
  }

  let idsDoWaba;

  try {
    idsDoWaba = await listarNumerosDoWabaNaGraph({ graphUrl, wabaId, token });
  } catch (erro) {
    throw traduzirFalhaDaGraph(erro, 'waba');
  }

  if (!idsDoWaba.includes(phoneNumberId)) {
    throw erroDePosse('wabaId', MENSAGENS_DA_POSSE.NUMERO_FORA_DO_WABA);
  }

  return { numeroExibicao: numero.numeroExibicao };
}
