/**
 * @file Regras puras do e-mail do lead (M6.4): o endereço da empresa e o código da resposta
 * (`empresa+<32 hexa>@dominio`), o que é resposta automática e a limpeza do que chega.
 */
import { randomBytes } from 'node:crypto';

import { dataEHoraLocal, fimDoDiaNoFuso } from '#shared/validators/index.js';

import {
  CABECALHO_DA_COPIA,
  ENDERECOS_RESERVADOS,
  LIMITES_EMAIL,
  PADRAO_ENDERECO,
} from '../constants.js';

const BYTES_DO_SUFIXO = 3;
const HIFEN = 1;
const NOME_PADRAO = 'empresa';
const MS_POR_DIA = 86_400_000;
const TAMANHO_DO_DIA_ISO = 10;
const RESPOSTA_AUTOMATICA = /^(?:bulk|junk|list|auto_reply)$/i;
const PARTES_DO_UUID = /^(.{8})(.{4})(.{4})(.{4})(.{12})$/;

/** @param {string} endereco */
export const enderecoAceito = (endereco) =>
  PADRAO_ENDERECO.test(endereco) && !ENDERECOS_RESERVADOS.includes(endereco);

/**
 * O endereço sugerido pelo nome da empresa. `comSufixo`: quando o nome já é de outra.
 *
 * @param {string} nome
 * @param {{ comSufixo?: boolean }} [opcoes]
 */
export function enderecoDoNome(nome, { comSufixo = false } = {}) {
  const limpo = nome
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-');
  /** @param {number} tamanho */
  const cortado = (tamanho) => limpo.slice(0, tamanho).replace(/^-+|-+$/g, '');
  const inteiro = cortado(LIMITES_EMAIL.ENDERECO_MAX);

  if (!comSufixo && enderecoAceito(inteiro)) {
    return inteiro;
  }

  const sufixo = randomBytes(BYTES_DO_SUFIXO).toString('hex');
  const base = cortado(LIMITES_EMAIL.ENDERECO_MAX - HIFEN - sufixo.length);

  return `${base || NOME_PADRAO}-${sufixo}`;
}

/** O endereço de resposta de uma mensagem. @param {string} endereco @param {string} id @param {string} dominio */
export const enderecoDeResposta = (endereco, id, dominio) =>
  `${endereco}+${id.replaceAll('-', '')}@${dominio}`;

/**
 * Os endereços do domínio de entrada entre os destinatários, com o código da resposta (o id da
 * mensagem respondida).
 *
 * @param {string[]} destinatarios
 * @param {string} dominio
 * @returns {{ endereco: string, codigo: string | null }[]}
 */
export function enderecosDaPlataforma(destinatarios, dominio) {
  return destinatarios.flatMap((destinatario) => {
    const [local, doDominio, ...resto] = destinatario.toLowerCase().split('@');

    if (resto.length > 0 || doDominio !== dominio.toLowerCase()) {
      return [];
    }

    const [endereco, codigo = ''] = local.split('+');

    return [
      {
        endereco,
        codigo: /^[0-9a-f]{32}$/.test(codigo)
          ? codigo.replace(PARTES_DO_UUID, '$1-$2-$3-$4-$5')
          : null,
      },
    ];
  });
}

/** @param {string | null | undefined} email @param {string | undefined} dominio */
export const ehDoDominio = (email, dominio) =>
  Boolean(email && dominio && email.toLowerCase().endsWith(`@${dominio.toLowerCase()}`));

/** A cópia que a plataforma mandou ao DONO, voltando. @param {Record<string, string>} cabecalhos */
export const ehCopiaDaPlataforma = (cabecalhos) =>
  cabecalhos[CABECALHO_DA_COPIA.toLowerCase()] !== undefined;

/** Férias, lista, robô: não é a pessoa escrevendo. @param {Record<string, string>} cabecalhos */
export function ehAutomatica(cabecalhos) {
  const enviado = (cabecalhos['auto-submitted'] ?? 'no').trim().toLowerCase();

  return (
    enviado !== 'no' ||
    RESPOSTA_AUTOMATICA.test((cabecalhos.precedence ?? '').trim()) ||
    cabecalhos['x-autoreply'] !== undefined ||
    cabecalhos['x-autorespond'] !== undefined
  );
}

/** Vai para o cabeçalho da nossa resposta, então só serve bem formado. @param {string | null} messageId */
export const idDaMensagem = (messageId) =>
  messageId && /^<[^<>\s]+>$/.test(messageId) && messageId.length <= LIMITES_EMAIL.MESSAGE_ID
    ? messageId
    : null;

/** Os Message-IDs que o e-mail diz responder. @param {Record<string, string>} cabecalhos */
export const respondeA = (cabecalhos) => cabecalhos['in-reply-to']?.match(/<[^<>\s]+>/g) ?? [];

/**
 * Texto de fora, para o banco: sem NUL (que o Postgres recusa), sem meio caractere, no limite.
 *
 * @param {string | null | undefined} texto
 * @param {number} limite
 */
export const limpar = (texto, limite) =>
  texto?.replaceAll('\u0000', '').slice(0, limite).toWellFormed().trim() || null;

/** Quando começou o dia de `agora` no fuso. @param {Date} agora @param {string} fuso */
export function inicioDoDia(agora, fuso) {
  const ontem = new Date(Date.parse(dataEHoraLocal(agora, fuso).data) - MS_POR_DIA);

  return new Date(
    fimDoDiaNoFuso(ontem.toISOString().slice(0, TAMANHO_DO_DIA_ISO), fuso).getTime() + 1,
  );
}
