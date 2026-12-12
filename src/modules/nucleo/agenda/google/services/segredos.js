/**
 * @file Segredos da integração com o Google (S2-B04): a cifra dos tokens em repouso (AES-256-GCM
 * do core, com VERSÃO da chave para rotação), o `state` assinado do OAuth (HMAC, com expiração,
 * preso ao tenant e ao usuário: anti-CSRF) e o PKCE derivado do `state` (o verificador nunca
 * sai do servidor nem é guardado). Funções puras sobre o ambiente: nada aqui lê banco.
 */
import { Buffer } from 'node:buffer';
import { createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import { URLSearchParams } from 'node:url';

import { BYTES_DA_CHAVE, chaveDoAmbiente, cifrar, decifrar } from '#core/crypto/cifra.js';

import {
  ENDERECOS_DO_GOOGLE,
  ESCOPOS_DO_GOOGLE,
  MOTIVOS_DO_RETORNO,
  TEMPOS_DO_GOOGLE,
  VARIAVEIS_DO_GOOGLE,
  VERSAO_PADRAO_DA_CHAVE,
} from '../constants.js';

const BYTES_DO_NONCE = 16;
const SEPARADOR = '.';
/** Partes do `state`: o payload e a assinatura. */
const PARTES_DO_ESTADO = 2;
const USO_DO_ESTADO = 'matiz-agenda-google-estado';
const USO_DO_PKCE = 'matiz-agenda-google-pkce';

/** @param {NodeJS.ProcessEnv} ambiente */
export function versaoDaChave(ambiente = process.env) {
  const lida = Number(ambiente[VARIAVEIS_DO_GOOGLE.VERSAO_DA_CHAVE]);

  return Number.isInteger(lida) && lida > 0 ? lida : VERSAO_PADRAO_DA_CHAVE;
}

/** @param {NodeJS.ProcessEnv} ambiente */
function chaveAtual(ambiente) {
  const chave = chaveDoAmbiente(VARIAVEIS_DO_GOOGLE.CHAVE, ambiente);

  if (!chave) {
    throw new Error('GOOGLE_TOKEN_KEY ausente ou inválida');
  }

  return chave;
}

/**
 * A chave da versão gravada: a atual, ou a anterior durante a rotação.
 *
 * @param {number} versao
 * @param {NodeJS.ProcessEnv} ambiente
 */
function chaveDaVersao(versao, ambiente) {
  const atual = versaoDaChave(ambiente);

  if (versao === atual) {
    return chaveAtual(ambiente);
  }

  const anterior = chaveDoAmbiente(VARIAVEIS_DO_GOOGLE.CHAVE_ANTERIOR, ambiente);

  if (versao === atual - 1 && anterior) {
    return anterior;
  }

  throw new Error(`Chave do Google da versão ${versao} indisponível`);
}

/**
 * Cifra um token para o banco. Saída em base64 (`iv | tag | cifrado`), mais a versão da chave.
 *
 * @param {string} token
 * @param {NodeJS.ProcessEnv} [ambiente]
 * @returns {{ cifrado: string, versao: number }}
 */
export function cifrarToken(token, ambiente = process.env) {
  return {
    cifrado: cifrar(token, chaveAtual(ambiente)).toString('base64'),
    versao: versaoDaChave(ambiente),
  };
}

/**
 * Lança com chave errada, versão sem chave ou valor adulterado.
 *
 * @param {string} cifrado
 * @param {number} versao
 * @param {NodeJS.ProcessEnv} [ambiente]
 * @returns {string}
 */
export function decifrarToken(cifrado, versao, ambiente = process.env) {
  return decifrar(Buffer.from(cifrado, 'base64'), chaveDaVersao(versao, ambiente));
}

/** A linha precisa ser recifrada com a chave atual? (rotação gradual: a cada renovação) */
export function precisaRecifrar(versao, ambiente = process.env) {
  return versao !== versaoDaChave(ambiente);
}

/**
 * Subchave própria de cada uso (a mesma chave do ambiente não assina e cifra com o mesmo byte).
 *
 * @param {string} uso
 * @param {NodeJS.ProcessEnv} ambiente
 */
function subchave(uso, ambiente) {
  return Buffer.from(
    hkdfSync('sha256', chaveAtual(ambiente), Buffer.alloc(0), uso, BYTES_DA_CHAVE),
  );
}

/** @param {Buffer | string} valor */
const base64url = (valor) => Buffer.from(valor).toString('base64url');

/** @param {string} payload  @param {NodeJS.ProcessEnv} ambiente */
const assinatura = (payload, ambiente) =>
  createHmac('sha256', subchave(USO_DO_ESTADO, ambiente)).update(payload).digest('base64url');

/**
 * Verificador do PKCE (RFC 7636), derivado do nonce do `state`: 43 caracteres de base64url.
 *
 * @param {string} nonce
 * @param {NodeJS.ProcessEnv} ambiente
 */
function verificadorDoNonce(nonce, ambiente) {
  return createHmac('sha256', subchave(USO_DO_PKCE, ambiente)).update(nonce).digest('base64url');
}

/** @param {string} verificador */
export const desafioDoPkce = (verificador) =>
  createHash('sha256').update(verificador).digest('base64url');

/**
 * Monta o `state` assinado de um pedido de conexão.
 *
 * @param {{ tenantId: string, usuarioId: string }} dono
 * @param {{ agora?: Date, ambiente?: NodeJS.ProcessEnv }} [opcoes]
 * @returns {{ estado: string, verificador: string }}
 */
export function assinarEstado({ tenantId, usuarioId }, opcoes = {}) {
  const ambiente = opcoes.ambiente ?? process.env;
  const agora = (opcoes.agora ?? new Date()).getTime();
  const nonce = base64url(randomBytes(BYTES_DO_NONCE));
  const payload = base64url(
    JSON.stringify({
      t: tenantId,
      u: usuarioId,
      n: nonce,
      e: agora + TEMPOS_DO_GOOGLE.ESTADO_VALIDO_MS,
    }),
  );

  return {
    estado: `${payload}${SEPARADOR}${assinatura(payload, ambiente)}`,
    verificador: verificadorDoNonce(nonce, ambiente),
  };
}

/** @param {string} a  @param {string} b */
function iguais(a, b) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);

  return x.length === y.length && timingSafeEqual(x, y);
}

/** @param {string} payload */
function lerPayload(payload) {
  try {
    const lido = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));

    return lido && typeof lido === 'object' ? lido : null;
  } catch {
    return null;
  }
}

/**
 * Confere o `state` que voltou do Google: assinatura, formato e validade.
 *
 * @param {unknown} estado
 * @param {{ agora?: Date, ambiente?: NodeJS.ProcessEnv }} [opcoes]
 * @returns {{ ok: true, tenantId: string, usuarioId: string, verificador: string } |
 *   { ok: false, motivo: string }}
 */
export function lerEstado(estado, opcoes = {}) {
  const ambiente = opcoes.ambiente ?? process.env;
  const agora = (opcoes.agora ?? new Date()).getTime();
  const invalido = { ok: /** @type {const} */ (false), motivo: MOTIVOS_DO_RETORNO.ESTADO_INVALIDO };
  const partes = typeof estado === 'string' ? estado.split(SEPARADOR) : [];

  if (partes.length !== PARTES_DO_ESTADO || !iguais(assinatura(partes[0], ambiente), partes[1])) {
    return invalido;
  }

  const payload = lerPayload(partes[0]);

  if (
    !payload ||
    typeof payload.t !== 'string' ||
    typeof payload.u !== 'string' ||
    typeof payload.n !== 'string' ||
    typeof payload.e !== 'number'
  ) {
    return invalido;
  }

  if (payload.e < agora) {
    return { ok: false, motivo: MOTIVOS_DO_RETORNO.ESTADO_EXPIRADO };
  }

  return {
    ok: true,
    tenantId: payload.t,
    usuarioId: payload.u,
    verificador: verificadorDoNonce(payload.n, ambiente),
  };
}

/**
 * A URL de autorização do Google: escopo mínimo, `access_type=offline` (refresh token),
 * `prompt=consent` (o Google só manda o refresh token na primeira autorização sem ele), `state`
 * assinado e PKCE S256.
 *
 * @param {{ clientId: string, redirectUri: string }} config
 * @param {{ estado: string, verificador: string }} pedido
 */
export function urlDeAutorizacao(config, { estado, verificador }) {
  const url = new URL(ENDERECOS_DO_GOOGLE.AUTORIZACAO);

  url.search = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: 'code',
    scope: ESCOPOS_DO_GOOGLE.join(' '),
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'false',
    state: estado,
    code_challenge: desafioDoPkce(verificador),
    code_challenge_method: 'S256',
  }).toString();

  return url.toString();
}
