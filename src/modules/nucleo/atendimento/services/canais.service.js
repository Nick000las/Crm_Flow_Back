/**
 * @file Serviço de cadastro, atualização e validação de canais do WhatsApp.
 */
import {
  AppError,
  erroDeConflito,
  erroDeValidacao,
  erroNaoEncontrado,
} from '#core/errors/app-error.js';

import {
  atualizarCanal,
  buscarCanal,
  inserirCanal,
  listarCanais,
} from '../adapters/canais-cadastro.repository.js';
import { ESTADOS_DO_CANAL, SQLSTATE_UNICIDADE } from '../constants.js';
import { cifrarTokenDoCanal } from './canal-token.service.js';

/**
 * SERVICE: cadastro de canais do WhatsApp. O token entra em claro e vai
 * cifrado para o banco (`CANAL_TOKEN_KEY`); a resposta nunca o traz, só
 * `tokenConfigurado`. Nada vai para log aqui.
 */

const MENSAGEM_NAO_ENCONTRADO = 'Canal não encontrado';
const MENSAGEM_NUMERO_REPETIDO = 'Este número já está cadastrado.';
const MENSAGEM_ATIVAR_SEM_TOKEN = 'Informe o token para ativar o canal.';
const MENSAGEM_TOKEN_DE_CANAL_ATIVO = 'Desative o canal antes de remover o token.';
const CODIGO_PRISMA_UNICIDADE = 'P2002';

/** @param {import('../adapters/canais-cadastro.repository.js').CanalDoCadastro} canal */
function paraResposta(canal) {
  return {
    id: canal.id,
    tipo: canal.tipo,
    nome: canal.nome,
    numeroExibicao: canal.numeroExibicao,
    phoneNumberId: canal.phoneNumberId,
    wabaId: canal.wabaId,
    estado: canal.estado,
    tokenConfigurado: canal.tokenConfigurado,
    criadoEm: canal.criadoEm.toISOString(),
    atualizadoEm: canal.atualizadoEm.toISOString(),
  };
}

/**
 * O Prisma devolve a violação de unicidade do SQL cru de formas diferentes
 * (P2010 com o SQLSTATE em `meta`, P2002, ou só na mensagem): olha as três.
 *
 * @param {unknown} erro
 */
function violouUnicidade(erro) {
  const e = /** @type {{ code?: string, message?: string, meta?: { code?: string } } | null} */ (
    erro
  );

  return (
    e?.code === CODIGO_PRISMA_UNICIDADE ||
    e?.meta?.code === SQLSTATE_UNICIDADE ||
    String(e?.message ?? '').includes(SQLSTATE_UNICIDADE)
  );
}

/**
 * Traduz a violação do índice único do número em 409, sem dizer de qual
 * empresa é o número.
 *
 * @template T
 * @param {() => Promise<T>} gravar
 * @returns {Promise<T>}
 */
async function gravarSemRepetirNumero(gravar) {
  try {
    return await gravar();
  } catch (erro) {
    if (!(erro instanceof AppError) && violouUnicidade(erro)) {
      throw erroDeConflito('phoneNumberId', MENSAGEM_NUMERO_REPETIDO);
    }

    throw erro;
  }
}

/**
 * Campo opcional em branco é campo vazio.
 *
 * @param {string | null | undefined} valor
 */
const vazioViraNulo = (valor) => (valor === undefined || valor === '' ? null : valor);

/** @param {string} tenantId */
export async function listarCanaisDoTenant(tenantId) {
  return (await listarCanais(tenantId)).map(paraResposta);
}

/**
 * @param {string} tenantId
 * @param {{
 *   nome: string, phoneNumberId: string, numeroExibicao?: string, wabaId?: string,
 *   token?: string, estado?: string,
 * }} corpo
 */
export async function cadastrarCanal(tenantId, corpo) {
  const estado = corpo.estado ?? ESTADOS_DO_CANAL.INATIVO;

  if (estado === ESTADOS_DO_CANAL.ATIVO && !corpo.token) {
    throw erroDeValidacao('estado', MENSAGEM_ATIVAR_SEM_TOKEN);
  }

  const tokenCifrado = corpo.token ? cifrarTokenDoCanal(corpo.token) : null;
  const canal = await gravarSemRepetirNumero(() =>
    inserirCanal(tenantId, {
      nome: corpo.nome,
      phoneNumberId: corpo.phoneNumberId,
      numeroExibicao: vazioViraNulo(corpo.numeroExibicao),
      wabaId: vazioViraNulo(corpo.wabaId),
      tokenCifrado,
      estado,
    }),
  );

  return paraResposta(canal);
}

/**
 * @param {string} tenantId
 * @param {string} canalId
 * @param {{
 *   nome?: string, phoneNumberId?: string, numeroExibicao?: string | null,
 *   wabaId?: string | null, token?: string | null, estado?: string,
 * }} corpo
 */
export async function editarCanal(tenantId, canalId, corpo) {
  const atual = await buscarCanal(tenantId, canalId);

  if (!atual) {
    throw erroNaoEncontrado(MENSAGEM_NAO_ENCONTRADO);
  }

  const apagaToken = corpo.token === null;
  const temTokenDepois = apagaToken ? false : Boolean(corpo.token) || atual.tokenConfigurado;
  const estadoDepois = corpo.estado ?? atual.estado;

  if (apagaToken && estadoDepois === ESTADOS_DO_CANAL.ATIVO) {
    throw erroDeValidacao('token', MENSAGEM_TOKEN_DE_CANAL_ATIVO);
  }

  if (corpo.estado === ESTADOS_DO_CANAL.ATIVO && !temTokenDepois) {
    throw erroDeValidacao('estado', MENSAGEM_ATIVAR_SEM_TOKEN);
  }

  /** @type {Parameters<typeof atualizarCanal>[2]} */
  const mudancas = {};

  if (corpo.nome !== undefined) {
    mudancas.nome = corpo.nome;
  }

  if (corpo.phoneNumberId !== undefined) {
    mudancas.phoneNumberId = corpo.phoneNumberId;
  }

  if (corpo.numeroExibicao !== undefined) {
    mudancas.numeroExibicao = vazioViraNulo(corpo.numeroExibicao);
  }

  if (corpo.wabaId !== undefined) {
    mudancas.wabaId = vazioViraNulo(corpo.wabaId);
  }

  if (corpo.estado !== undefined) {
    mudancas.estado = corpo.estado;
  }

  if (apagaToken) {
    mudancas.tokenCifrado = null;
  } else if (corpo.token) {
    mudancas.tokenCifrado = cifrarTokenDoCanal(corpo.token);
  }

  const canal = await gravarSemRepetirNumero(() => atualizarCanal(tenantId, canalId, mudancas));

  if (!canal) {
    throw erroNaoEncontrado(MENSAGEM_NAO_ENCONTRADO);
  }

  return paraResposta(canal);
}
