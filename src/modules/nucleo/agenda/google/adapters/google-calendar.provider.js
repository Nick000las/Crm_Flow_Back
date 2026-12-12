/**
 * @file ADAPTER: o provedor REAL do Google (OAuth 2.0 e Calendar API v3) por `fetch` nativo, sem
 * biblioteca. Trocar código por token, renovar, revogar, listar calendários, listar ocupado
 * (só id, estado, transparência, início e fim de cada evento) e criar, atualizar e remover o
 * evento de uma reserva. Toda falha sai como `ErroDoGoogle` com tipo de lista fechada; token e
 * corpo de resposta nunca vão para a mensagem do erro nem para log.
 */
import { URLSearchParams } from 'node:url';

import { HTTP_STATUS } from '#shared/constants/index.js';

import {
  ENDERECOS_DO_GOOGLE,
  LIMITES_DO_GOOGLE,
  TEMPOS_DO_GOOGLE,
  TIPOS_DE_ERRO_DO_GOOGLE,
} from '../constants.js';
import { ErroDoGoogle } from '../erro-do-google.js';

/**
 * @typedef {{ clientId: string, clientSecret: string, redirectUri: string }} ConfiguracaoDoGoogle
 * @typedef {{ accessToken: string, refreshToken: string | null, expiraEmSegundos: number,
 *   escopos: string }} TokensDoGoogle
 * @typedef {{ id: string, nome: string, principal: boolean }} CalendarioDoGoogle
 * @typedef {{ eventoId: string, inicio: string, fim: string, diaInteiro: boolean }}
 *   OcupadoDoGoogle  `inicio`/`fim`: ISO com fuso, ou `AAAA-MM-DD` quando `diaInteiro`
 * @typedef {{ id: string, titulo: string, descricao: string, inicio: string, fim: string }}
 *   EventoDaReserva
 *
 * @typedef {object} ProvedorDoGoogle  a interface mínima; o fake dos testes tem a mesma forma
 * @property {(p: { config: ConfiguracaoDoGoogle, codigo: string, verificador: string }) =>
 *   Promise<TokensDoGoogle>} trocarCodigo
 * @property {(p: { config: ConfiguracaoDoGoogle, refreshToken: string }) =>
 *   Promise<{ accessToken: string, expiraEmSegundos: number }>} renovar
 * @property {(p: { token: string }) => Promise<void>} revogar
 * @property {(p: { accessToken: string }) => Promise<CalendarioDoGoogle[]>} listarCalendarios
 * @property {(p: { accessToken: string, calendarioId: string, de: Date, ate: Date }) =>
 *   Promise<OcupadoDoGoogle[]>} listarOcupados
 * @property {(p: { accessToken: string, calendarioId: string, evento: EventoDaReserva }) =>
 *   Promise<{ eventoId: string }>} criarEvento
 * @property {(p: { accessToken: string, calendarioId: string, eventoId: string,
 *   evento: EventoDaReserva }) => Promise<{ eventoId: string }>} atualizarEvento
 * @property {(p: { accessToken: string, calendarioId: string, eventoId: string }) =>
 *   Promise<void>} removerEvento
 */

const T = TIPOS_DE_ERRO_DO_GOOGLE;
/** Motivos de 403 do Google que são limite de taxa (repetir depois), não recusa. */
const LIMITES_DE_TAXA = new Set(['rateLimitExceeded', 'userRateLimitExceeded']);

/** @param {Response} resposta */
async function corpoJson(resposta) {
  try {
    return await resposta.json();
  } catch {
    return null;
  }
}

/**
 * @param {string} url
 * @param {RequestInit} init
 */
async function chamar(url, init) {
  try {
    // `globalThis` na hora da chamada (fetch nativo; o teste pode trocar por um falso).
    return await globalThis.fetch(url, {
      ...init,
      signal: globalThis.AbortSignal.timeout(TEMPOS_DO_GOOGLE.TEMPO_DA_CHAMADA_MS),
    });
  } catch {
    throw new ErroDoGoogle(T.TRANSITORIO);
  }
}

/**
 * Resposta de erro do endpoint de token (`/token`, `/revoke`) → `ErroDoGoogle`.
 *
 * @param {Response} resposta
 */
async function erroDoToken(resposta) {
  const corpo = await corpoJson(resposta);
  const codigo = typeof corpo?.error === 'string' ? corpo.error : null;

  if (
    resposta.status === HTTP_STATUS.TOO_MANY_REQUESTS ||
    resposta.status >= HTTP_STATUS.INTERNAL_SERVER_ERROR
  ) {
    return new ErroDoGoogle(T.TRANSITORIO, { status: resposta.status, codigo });
  }

  if (codigo === 'invalid_grant' || resposta.status === HTTP_STATUS.UNAUTHORIZED) {
    return new ErroDoGoogle(T.TOKEN_INVALIDO, { status: resposta.status, codigo });
  }

  return new ErroDoGoogle(T.RECUSADO, { status: resposta.status, codigo });
}

/**
 * Resposta de erro da Calendar API → `ErroDoGoogle`.
 *
 * @param {Response} resposta
 */
async function erroDaApi(resposta) {
  const { status } = resposta;
  const corpo = await corpoJson(resposta);
  const motivo = corpo?.error?.errors?.[0]?.reason ?? null;
  const detalhes = { status, codigo: typeof motivo === 'string' ? motivo : null };

  if (status === HTTP_STATUS.UNAUTHORIZED) {
    return new ErroDoGoogle(T.TOKEN_INVALIDO, detalhes);
  }

  if (status === HTTP_STATUS.NOT_FOUND || status === HTTP_STATUS.GONE) {
    return new ErroDoGoogle(T.NAO_ENCONTRADO, detalhes);
  }

  if (status === HTTP_STATUS.CONFLICT) {
    return new ErroDoGoogle(T.JA_EXISTE, detalhes);
  }

  if (
    status === HTTP_STATUS.TOO_MANY_REQUESTS ||
    status >= HTTP_STATUS.INTERNAL_SERVER_ERROR ||
    (status === HTTP_STATUS.FORBIDDEN && LIMITES_DE_TAXA.has(detalhes.codigo ?? ''))
  ) {
    return new ErroDoGoogle(T.TRANSITORIO, detalhes);
  }

  return new ErroDoGoogle(T.RECUSADO, detalhes);
}

/**
 * POST de formulário no endpoint de token.
 *
 * @param {Record<string, string>} campos
 */
async function pedirToken(campos) {
  const resposta = await chamar(ENDERECOS_DO_GOOGLE.TOKEN, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams(campos).toString(),
  });

  if (!resposta.ok) {
    throw await erroDoToken(resposta);
  }

  const corpo = await corpoJson(resposta);

  if (typeof corpo?.access_token !== 'string') {
    throw new ErroDoGoogle(T.RECUSADO, { status: resposta.status, codigo: 'sem_access_token' });
  }

  return corpo;
}

/**
 * Chamada autenticada à Calendar API. `204` devolve `null`.
 *
 * @param {string} accessToken
 * @param {string} caminho  já com o calendário codificado
 * @param {{ metodo?: string, consulta?: Record<string, string>, corpo?: unknown }} [opcoes]
 */
async function api(accessToken, caminho, { metodo = 'GET', consulta, corpo } = {}) {
  const url = new URL(`${ENDERECOS_DO_GOOGLE.CALENDAR}${caminho}`);

  for (const [chave, valor] of Object.entries(consulta ?? {})) {
    url.searchParams.set(chave, valor);
  }

  const resposta = await chamar(url.toString(), {
    method: metodo,
    headers: {
      authorization: `Bearer ${accessToken}`,
      accept: 'application/json',
      ...(corpo === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: corpo === undefined ? undefined : JSON.stringify(corpo),
  });

  if (!resposta.ok) {
    throw await erroDaApi(resposta);
  }

  return resposta.status === HTTP_STATUS.OK ? corpoJson(resposta) : null;
}

/** @param {string} calendarioId */
const doCalendario = (calendarioId) => `/calendars/${encodeURIComponent(calendarioId)}/events`;

/** @param {EventoDaReserva} evento */
function corpoDoEvento(evento) {
  return {
    summary: evento.titulo,
    description: evento.descricao,
    start: { dateTime: evento.inicio },
    end: { dateTime: evento.fim },
    status: 'confirmed',
    transparency: 'opaque',
  };
}

/**
 * Um item de `events.list` → ocupado, ou `null` se não ocupa (cancelado, "livre" ou sem hora).
 *
 * @param {Record<string, any>} item
 * @returns {OcupadoDoGoogle | null}
 */
export function ocupadoDoItem(item) {
  if (!item || typeof item.id !== 'string' || item.status === 'cancelled') {
    return null;
  }

  if (item.transparency === 'transparent') {
    return null;
  }

  const inicio = item.start?.dateTime ?? item.start?.date;
  const fim = item.end?.dateTime ?? item.end?.date;

  if (typeof inicio !== 'string' || typeof fim !== 'string') {
    return null;
  }

  return { eventoId: item.id, inicio, fim, diaInteiro: !item.start?.dateTime };
}

/** @type {ProvedorDoGoogle} */
export const provedorGoogleReal = Object.freeze({
  async trocarCodigo({ config, codigo, verificador }) {
    const corpo = await pedirToken({
      code: codigo,
      client_id: config.clientId,
      client_secret: config.clientSecret,
      redirect_uri: config.redirectUri,
      grant_type: 'authorization_code',
      code_verifier: verificador,
    });

    return {
      accessToken: corpo.access_token,
      refreshToken: typeof corpo.refresh_token === 'string' ? corpo.refresh_token : null,
      expiraEmSegundos: Number(corpo.expires_in) || 0,
      escopos: typeof corpo.scope === 'string' ? corpo.scope : '',
    };
  },

  async renovar({ config, refreshToken }) {
    const corpo = await pedirToken({
      refresh_token: refreshToken,
      client_id: config.clientId,
      client_secret: config.clientSecret,
      grant_type: 'refresh_token',
    });

    return { accessToken: corpo.access_token, expiraEmSegundos: Number(corpo.expires_in) || 0 };
  },

  async revogar({ token }) {
    const resposta = await chamar(ENDERECOS_DO_GOOGLE.REVOGACAO, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token }).toString(),
    });

    // Token já inválido no Google também é "revogado".
    if (!resposta.ok && resposta.status !== HTTP_STATUS.BAD_REQUEST) {
      throw await erroDoToken(resposta);
    }
  },

  async listarCalendarios({ accessToken }) {
    const calendarios = [];
    let pagina = null;

    for (let lidas = 0; lidas < LIMITES_DO_GOOGLE.PAGINAS_MAXIMAS; lidas += 1) {
      const corpo = await api(accessToken, '/users/me/calendarList', {
        consulta: {
          minAccessRole: 'writer',
          fields: 'items(id,summary,summaryOverride,primary),nextPageToken',
          ...(pagina ? { pageToken: pagina } : {}),
        },
      });

      for (const item of corpo?.items ?? []) {
        calendarios.push({
          id: String(item.id),
          nome: String(item.summaryOverride ?? item.summary ?? item.id),
          principal: item.primary === true,
        });
      }

      pagina = corpo?.nextPageToken ?? null;

      if (!pagina || calendarios.length >= LIMITES_DO_GOOGLE.CALENDARIOS_MAXIMOS) {
        break;
      }
    }

    return calendarios.slice(0, LIMITES_DO_GOOGLE.CALENDARIOS_MAXIMOS);
  },

  async listarOcupados({ accessToken, calendarioId, de, ate }) {
    const ocupados = [];
    let pagina = null;

    for (let lidas = 0; lidas < LIMITES_DO_GOOGLE.PAGINAS_MAXIMAS; lidas += 1) {
      const corpo = await api(accessToken, doCalendario(calendarioId), {
        consulta: {
          timeMin: de.toISOString(),
          timeMax: ate.toISOString(),
          singleEvents: 'true',
          showDeleted: 'false',
          maxResults: String(LIMITES_DO_GOOGLE.OCUPADOS_POR_LEITURA),
          // Só o necessário para saber "ocupado de X a Y": nada de título, descrição ou convidados.
          fields: 'items(id,status,transparency,start,end),nextPageToken',
          ...(pagina ? { pageToken: pagina } : {}),
        },
      });

      for (const item of corpo?.items ?? []) {
        const ocupado = ocupadoDoItem(item);

        if (ocupado) {
          ocupados.push(ocupado);
        }
      }

      pagina = corpo?.nextPageToken ?? null;

      if (!pagina || ocupados.length >= LIMITES_DO_GOOGLE.OCUPADOS_POR_LEITURA) {
        break;
      }
    }

    return ocupados.slice(0, LIMITES_DO_GOOGLE.OCUPADOS_POR_LEITURA);
  },

  async criarEvento({ accessToken, calendarioId, evento }) {
    const corpo = await api(accessToken, doCalendario(calendarioId), {
      metodo: 'POST',
      consulta: { fields: 'id' },
      corpo: { id: evento.id, ...corpoDoEvento(evento) },
    });

    return { eventoId: String(corpo?.id ?? evento.id) };
  },

  async atualizarEvento({ accessToken, calendarioId, eventoId, evento }) {
    const corpo = await api(
      accessToken,
      `${doCalendario(calendarioId)}/${encodeURIComponent(eventoId)}`,
      { metodo: 'PATCH', consulta: { fields: 'id' }, corpo: corpoDoEvento(evento) },
    );

    return { eventoId: String(corpo?.id ?? eventoId) };
  },

  async removerEvento({ accessToken, calendarioId, eventoId }) {
    await api(accessToken, `${doCalendario(calendarioId)}/${encodeURIComponent(eventoId)}`, {
      metodo: 'DELETE',
    });
  },
});
