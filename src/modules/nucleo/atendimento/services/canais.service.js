/**
 * @file Serviço de cadastro, atualização e validação de canais do WhatsApp.
 */
import {
  AppError,
  erroDeConflito,
  erroDeValidacao,
  erroNaoEncontrado,
} from '#core/errors/app-error.js';
import { buscarFila } from '#modules/nucleo/atendimento/roteamento/roteamento.publico.js';

import { buscarTokenCifradoDoCanal } from '../adapters/canais.repository.js';
import {
  atualizarCanal,
  buscarCanal,
  inserirCanal,
  listarCanais,
} from '../adapters/canais-cadastro.repository.js';
import { ESTADOS_DO_CANAL, SQLSTATE_UNICIDADE } from '../constants.js';
import { MENSAGENS_DA_POSSE } from '../posse/constants.js';
import { cifrarTokenDoCanal, decifrarTokenDoCanal } from './canal-token.service.js';
import { conferirPosseDoNumero } from './posse-do-numero.service.js';

/**
 * SERVICE: cadastro de canais do WhatsApp. O token entra em claro e vai
 * cifrado para o banco (`CANAL_TOKEN_KEY`); a resposta nunca o traz, só
 * `tokenConfigurado`. Nada vai para log aqui.
 *
 * Posse do número (R-30, decisão A): com token e WABA, o número é conferido
 * na Meta (`posse-do-numero.service.js`) antes de gravar, na criação e na
 * edição que muda `phoneNumberId`, `wabaId` ou token, e sempre que o canal
 * passa a ativo. Canal sem token ou sem WABA pode ser salvo, mas só inativo.
 */

const MENSAGEM_NAO_ENCONTRADO = 'Canal não encontrado';
const MENSAGEM_FILA_NAO_ENCONTRADA = 'Fila não encontrada';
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
    filaId: canal.filaId,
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
  const wabaId = vazioViraNulo(corpo.wabaId);

  if (estado === ESTADOS_DO_CANAL.ATIVO && !corpo.token) {
    throw erroDeValidacao('estado', MENSAGEM_ATIVAR_SEM_TOKEN);
  }

  if (estado === ESTADOS_DO_CANAL.ATIVO && !wabaId) {
    throw erroDeValidacao('wabaId', MENSAGENS_DA_POSSE.WABA_PARA_ATIVAR);
  }

  // Cifra antes de conferir: sem `CANAL_TOKEN_KEY` o 503 sai sem chamar a Meta.
  const tokenCifrado = corpo.token ? cifrarTokenDoCanal(corpo.token) : null;
  const conferido =
    corpo.token && wabaId
      ? await conferirPosseDoNumero({
          tenantId,
          phoneNumberId: corpo.phoneNumberId,
          wabaId,
          token: corpo.token,
        })
      : null;

  const canal = await gravarSemRepetirNumero(() =>
    inserirCanal(tenantId, {
      nome: corpo.nome,
      phoneNumberId: corpo.phoneNumberId,
      numeroExibicao: vazioViraNulo(corpo.numeroExibicao) ?? conferido?.numeroExibicao ?? null,
      wabaId,
      tokenCifrado,
      estado,
    }),
  );

  return paraResposta(canal);
}

/**
 * O que a edição muda na identidade do canal e se ela pede a conferência na
 * Meta. Token novo conta sempre como mudança (o guardado não é comparado).
 *
 * @param {import('../adapters/canais-cadastro.repository.js').CanalDoCadastro} atual
 * @param {{ phoneNumberId?: string, wabaId?: string | null, token?: string | null }} corpo
 * @param {{ estadoDepois: string, temTokenDepois: boolean }} depois
 */
function identidadeDaEdicao(atual, corpo, { estadoDepois, temTokenDepois }) {
  const phoneNumberId = corpo.phoneNumberId ?? atual.phoneNumberId;
  const wabaId = corpo.wabaId === undefined ? atual.wabaId : vazioViraNulo(corpo.wabaId);
  const mudou =
    phoneNumberId !== atual.phoneNumberId || wabaId !== atual.wabaId || Boolean(corpo.token);
  const ativando =
    estadoDepois === ESTADOS_DO_CANAL.ATIVO && atual.estado !== ESTADOS_DO_CANAL.ATIVO;
  const exigeConferencia = (mudou || ativando) && estadoDepois === ESTADOS_DO_CANAL.ATIVO;

  return {
    phoneNumberId,
    wabaId,
    mudouNumero: phoneNumberId !== atual.phoneNumberId,
    faltaWaba: exigeConferencia && !wabaId,
    conferir: (mudou || ativando) && temTokenDepois && Boolean(wabaId),
  };
}

/**
 * O token para conferir: o que veio no corpo ou o já guardado, decifrado só
 * para a chamada à Meta.
 *
 * @param {string} tenantId
 * @param {string} canalId
 * @param {string | null | undefined} tokenDoCorpo
 */
async function tokenParaConferir(tenantId, canalId, tokenDoCorpo) {
  if (tokenDoCorpo) {
    return tokenDoCorpo;
  }

  const guardado = await buscarTokenCifradoDoCanal(tenantId, canalId);

  if (!guardado) {
    throw erroDeValidacao('estado', MENSAGEM_ATIVAR_SEM_TOKEN);
  }

  return decifrarTokenDoCanal(guardado);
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

  const identidade = identidadeDaEdicao(atual, corpo, { estadoDepois, temTokenDepois });

  if (identidade.faltaWaba) {
    throw erroDeValidacao('wabaId', MENSAGENS_DA_POSSE.WABA_PARA_ATIVAR);
  }

  // Cifra antes de conferir: sem `CANAL_TOKEN_KEY` o 503 sai sem chamar a Meta.
  const tokenCifradoNovo = corpo.token ? cifrarTokenDoCanal(corpo.token) : null;
  const conferido = identidade.conferir
    ? await conferirPosseDoNumero({
        tenantId,
        phoneNumberId: identidade.phoneNumberId,
        wabaId: /** @type {string} */ (identidade.wabaId),
        token: await tokenParaConferir(tenantId, canalId, corpo.token),
      })
    : null;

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
  } else if (conferido?.numeroExibicao && (identidade.mudouNumero || !atual.numeroExibicao)) {
    // Sem número de exibição digitado, fica o que a Meta mostrou.
    mudancas.numeroExibicao = conferido.numeroExibicao;
  }

  if (corpo.wabaId !== undefined) {
    mudancas.wabaId = vazioViraNulo(corpo.wabaId);
  }

  if (corpo.estado !== undefined) {
    mudancas.estado = corpo.estado;
  }

  if (apagaToken) {
    mudancas.tokenCifrado = null;
  } else if (tokenCifradoNovo) {
    mudancas.tokenCifrado = tokenCifradoNovo;
  }

  const canal = await gravarSemRepetirNumero(() => atualizarCanal(tenantId, canalId, mudancas));

  if (!canal) {
    throw erroNaoEncontrado(MENSAGEM_NAO_ENCONTRADO);
  }

  return paraResposta(canal);
}

/**
 * S3-C06 (CAN-04): a fila em que as conversas novas do número entram (`null` = a fila padrão).
 * A fila precisa ser do tenant (400 em `filaId`); a FK composta garante o mesmo no banco. Não
 * mexe no token nem confere a posse do número. Conversa que já tem fila não muda.
 *
 * @param {string} tenantId
 * @param {string} canalId
 * @param {{ filaId: string | null }} corpo
 */
export async function vincularFilaDoCanal(tenantId, canalId, { filaId }) {
  if (!(await buscarCanal(tenantId, canalId))) {
    throw erroNaoEncontrado(MENSAGEM_NAO_ENCONTRADO);
  }

  if (filaId && !(await buscarFila(tenantId, filaId))) {
    throw erroDeValidacao('filaId', MENSAGEM_FILA_NAO_ENCONTRADA);
  }

  const canal = await atualizarCanal(tenantId, canalId, { filaId });

  if (!canal) {
    throw erroNaoEncontrado(MENSAGEM_NAO_ENCONTRADO);
  }

  return paraResposta(canal);
}
