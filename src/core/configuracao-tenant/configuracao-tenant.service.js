/**
 * @file Configuração por tenant (S2-A18): lê o valor do tenant ou o padrão do segmento (com cache
 * curto, invalidado na gravação), grava nova versão validada pelo esquema da chave, lista o
 * histórico e restaura uma versão antiga como versão nova. Decide permissão e erros; o SQL é do
 * repository.
 */
import { cacheDel, lerComCache } from '#core/cache/cache.js';
import { AppError } from '#core/errors/app-error.js';
import { listarModulosAtivos, moduloAtivo } from '#core/tenant/module-access.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  buscarAtualNaTransacao,
  buscarConfiguracaoAtual,
  buscarVersao,
  comTransacaoDaConfiguracao,
  gravarVersao,
  listarVersoes,
  travarChave,
} from './configuracao-tenant.repository.js';
import {
  CONFIGURACAO_TENANT,
  FONTES_DO_VALOR,
  MENSAGENS_DA_CONFIGURACAO,
  ORIGENS_DA_VERSAO,
  PAPEIS_DA_CONFIGURACAO,
  SEGMENTO_DO_MODULO,
  SEGMENTOS,
} from './constants.js';
import { acharChaveDeConfiguracao } from './registro.js';

/**
 * @typedef {import('#core/types/module.js').Ator} Ator
 * @typedef {import('#core/types/module.js').TenantContext} TenantContext
 * @typedef {import('./registro.js').ChaveDeConfiguracao} ChaveDeConfiguracao
 * @typedef {import('./configuracao-tenant.repository.js').LinhaAtual} LinhaAtual
 * @typedef {{
 *   chave: string, valor: unknown, fonte: 'tenant' | 'padrao', segmento: string,
 *   versao: number, versaoEsquema: number,
 *   atualizadoEm: string | null, atualizadoPor: string | null,
 * }} Configuracao
 * @typedef {{
 *   versaoAtual?: number,
 *   aoGravar?: (tx: import('./configuracao-tenant.repository.js').Transacao) => Promise<unknown>,
 * }} OpcoesDeGravacao  `aoGravar` roda na mesma transação, depois da versão nova; lançar desfaz tudo
 */

const SEM_VERSAO = 0;

/** @param {string} tenantId @param {string} chave */
const chaveDoCache = (tenantId, chave) =>
  `${CONFIGURACAO_TENANT.PREFIXO_CACHE}:${tenantId}:${chave}`;

// ---------------------------------------------------------------------------
// Leitura
// ---------------------------------------------------------------------------

/**
 * O valor que vale para o tenant: o gravado (migrado para o esquema atual)
 * ou o padrão do segmento. É o que os módulos usam no dia a dia.
 *
 * @param {string} tenantId
 * @param {string} chave
 * @returns {Promise<unknown>}
 */
export async function lerConfiguracao(tenantId, chave) {
  return (await obterConfiguracao(tenantId, chave)).valor;
}

/**
 * Valor com a origem e a versão, para a tela de configuração.
 *
 * @param {string} tenantId
 * @param {string} chave
 * @returns {Promise<Configuracao>}
 */
export async function obterConfiguracao(tenantId, chave) {
  const { definicao } = exigirDefinicao(chave);
  const linha = await lerLinhaComCache(tenantId, chave);
  const segmento = await segmentoDoTenant(tenantId);
  const valorDoTenant = linha ? valorNoEsquemaAtual(definicao, linha) : null;

  if (!linha || !valorDoTenant) {
    return {
      chave,
      valor: padraoDoSegmento(definicao, segmento),
      fonte: FONTES_DO_VALOR.PADRAO,
      segmento,
      versao: linha?.versao ?? SEM_VERSAO,
      versaoEsquema: definicao.versaoEsquema,
      atualizadoEm: linha ? emIso(linha.atualizadoEm) : null,
      atualizadoPor: linha?.atualizadoPor ?? null,
    };
  }

  return {
    chave,
    valor: valorDoTenant.valor,
    fonte: FONTES_DO_VALOR.TENANT,
    segmento,
    versao: linha.versao,
    versaoEsquema: definicao.versaoEsquema,
    atualizadoEm: emIso(linha.atualizadoEm),
    atualizadoPor: linha.atualizadoPor,
  };
}

/**
 * Cache da linha crua (ou `null`, "nunca gravou"). Migração e validação são
 * aplicadas depois do cache, então mudar o esquema não exige limpar nada.
 *
 * @param {string} tenantId
 * @param {string} chave
 * @returns {Promise<LinhaAtual | null>}
 */
function lerLinhaComCache(tenantId, chave) {
  return lerComCache(chaveDoCache(tenantId, chave), CONFIGURACAO_TENANT.TTL_CACHE_SEGUNDOS, () =>
    buscarConfiguracaoAtual({ tenantId, chave }),
  );
}

/**
 * Segmento do tenant pelo módulo vertical contratado; sem vertical, genérico.
 *
 * @param {string} tenantId
 */
export async function segmentoDoTenant(tenantId) {
  const ativos = await listarModulosAtivos(tenantId);
  const casado = SEGMENTO_DO_MODULO.find(({ modulo }) => ativos.includes(modulo));

  return casado?.segmento ?? SEGMENTOS.GENERICO;
}

/**
 * Cópia do padrão do segmento (ou do genérico): quem lê pode mexer no valor
 * sem alterar o padrão de fábrica.
 *
 * @param {ChaveDeConfiguracao} definicao
 * @param {string} segmento
 */
function padraoDoSegmento(definicao, segmento) {
  const padroes = /** @type {Record<string, unknown>} */ (definicao.padroes);
  const valor = padroes[segmento] === undefined ? padroes[SEGMENTOS.GENERICO] : padroes[segmento];

  return copiaJson(valor);
}

/**
 * Leva o valor gravado ao esquema atual e valida. `null` se não der: um
 * valor antigo que não vale mais cai no padrão em vez de quebrar a tela.
 *
 * @param {ChaveDeConfiguracao} definicao
 * @param {{ valor: unknown, versaoEsquema: number }} gravado
 * @returns {{ valor: unknown } | null}
 */
export function valorNoEsquemaAtual(definicao, gravado) {
  let valor = gravado.valor;

  if (gravado.versaoEsquema > definicao.versaoEsquema) {
    return null;
  }

  try {
    if (gravado.versaoEsquema < definicao.versaoEsquema) {
      valor = /** @type {NonNullable<ChaveDeConfiguracao['migrar']>} */ (definicao.migrar)(
        copiaJson(valor),
        gravado.versaoEsquema,
      );
    }
  } catch {
    return null;
  }

  const resultado = definicao.esquema.safeParse(valor);

  return resultado.success ? { valor: resultado.data } : null;
}

// ---------------------------------------------------------------------------
// Gravação, histórico e restauração
// ---------------------------------------------------------------------------

/**
 * Grava uma nova versão do valor. Valida pelo esquema da chave; a linha
 * atual e o histórico mudam na mesma transação. `versaoAtual`, se enviada,
 * precisa ser a versão em vigor (senão 409: alguém salvou antes).
 *
 * @param {string} tenantId
 * @param {string} chave
 * @param {unknown} valor
 * @param {Ator} ator
 * @param {OpcoesDeGravacao} [opcoes]
 * @returns {Promise<Configuracao>}
 */
export async function salvarConfiguracao(tenantId, chave, valor, ator, opcoes = {}) {
  exigirQuemEdita(tenantId, ator);

  const { definicao } = exigirDefinicao(chave);
  const validado = validarValor(definicao, valor);

  return gravarNovaVersao({
    tenantId,
    definicao,
    valor: validado,
    ator,
    origem: ORIGENS_DA_VERSAO.EDICAO,
    restauradaDe: null,
    versaoAtual: opcoes.versaoAtual,
    aoGravar: opcoes.aoGravar,
  });
}

/**
 * Restaura o conteúdo de uma versão antiga como uma versão NOVA. O histórico
 * nunca é apagado: a versão restaurada continua lá, e a nova aponta para ela.
 *
 * @param {string} tenantId
 * @param {string} chave
 * @param {number} versao
 * @param {Ator} ator
 * @param {OpcoesDeGravacao} [opcoes]
 * @returns {Promise<Configuracao>}
 */
export async function restaurarVersao(tenantId, chave, versao, ator, opcoes = {}) {
  exigirQuemEdita(tenantId, ator);

  const { definicao } = exigirDefinicao(chave);

  return gravarNovaVersao({
    tenantId,
    definicao,
    valor: null,
    ator,
    origem: ORIGENS_DA_VERSAO.RESTAURACAO,
    restauradaDe: versao,
    versaoAtual: opcoes.versaoAtual,
  });
}

/**
 * @param {{
 *   tenantId: string, definicao: ChaveDeConfiguracao, valor: unknown, ator: Ator,
 *   origem: string, restauradaDe: number | null, versaoAtual?: number,
 *   aoGravar?: OpcoesDeGravacao['aoGravar'],
 * }} gravacao
 * @returns {Promise<Configuracao>}
 */
async function gravarNovaVersao(gravacao) {
  const { tenantId, definicao, ator, origem, restauradaDe } = gravacao;
  const chave = definicao.id;

  const linha = await comTransacaoDaConfiguracao(tenantId, async (tx) => {
    await travarChave(tx, { tenantId, chave });

    const atual = await buscarAtualNaTransacao(tx, { tenantId, chave });
    const versaoEmVigor = atual?.versao ?? SEM_VERSAO;

    if (gravacao.versaoAtual !== undefined && gravacao.versaoAtual !== versaoEmVigor) {
      throw erroDeConflito(versaoEmVigor);
    }

    const valor =
      restauradaDe === null
        ? gravacao.valor
        : await valorDaVersaoRestaurada(tx, { tenantId, definicao, versao: restauradaDe });

    const gravada = await gravarVersao(tx, {
      tenantId,
      chave,
      versao: versaoEmVigor + 1,
      versaoEsquema: definicao.versaoEsquema,
      valor,
      usuarioId: ator.origem === 'sistema' ? null : ator.usuarioId,
      origem,
      restauradaDe,
    });

    await gravacao.aoGravar?.(tx);

    return gravada;
  });

  await cacheDel(chaveDoCache(tenantId, chave));

  return {
    chave,
    valor: linha.valor,
    fonte: FONTES_DO_VALOR.TENANT,
    segmento: await segmentoDoTenant(tenantId),
    versao: linha.versao,
    versaoEsquema: linha.versaoEsquema,
    atualizadoEm: emIso(linha.atualizadoEm),
    atualizadoPor: linha.atualizadoPor,
  };
}

/**
 * @param {import('./configuracao-tenant.repository.js').Transacao} tx
 * @param {{ tenantId: string, definicao: ChaveDeConfiguracao, versao: number }} alvo
 */
async function valorDaVersaoRestaurada(tx, { tenantId, definicao, versao }) {
  const antiga = await buscarVersao(tx, { tenantId, chave: definicao.id, versao });

  if (!antiga) {
    throw new AppError({
      statusCode: HTTP_STATUS.NOT_FOUND,
      code: ERROR_CODES.RESOURCE_NOT_FOUND,
      message: MENSAGENS_DA_CONFIGURACAO.VERSAO_NAO_ENCONTRADA,
      fields: { versao: [MENSAGENS_DA_CONFIGURACAO.VERSAO_NAO_ENCONTRADA] },
    });
  }

  const migrado = valorNoEsquemaAtual(definicao, antiga);

  if (!migrado) {
    const mensagem = MENSAGENS_DA_CONFIGURACAO.VERSAO_INCOMPATIVEL(versao);

    throw new AppError({
      statusCode: HTTP_STATUS.BAD_REQUEST,
      code: ERROR_CODES.VALIDATION_ERROR,
      message: mensagem,
      fields: { versao: [mensagem] },
    });
  }

  return migrado.valor;
}

/**
 * O histórico da chave, da versão mais nova para a mais antiga. O valor sai
 * como foi gravado, com a versão do esquema daquela época.
 *
 * @param {string} tenantId
 * @param {string} chave
 * @param {{ limite?: number }} [consulta]
 */
export async function listarHistorico(tenantId, chave, consulta = {}) {
  exigirDefinicao(chave);

  const versoes = await listarVersoes({
    tenantId,
    chave,
    limite: consulta.limite ?? CONFIGURACAO_TENANT.HISTORICO_PADRAO,
  });

  return versoes.map((versao) => ({
    versao: versao.versao,
    versaoEsquema: versao.versaoEsquema,
    valor: versao.valor,
    origem: versao.origem,
    restauradaDe: versao.restauradaDe,
    autor: versao.usuarioId ? { id: versao.usuarioId, nome: versao.usuarioNome } : null,
    criadoEm: emIso(versao.criadoEm),
  }));
}

// ---------------------------------------------------------------------------
// Pela tela (HTTP): papel do token e módulo dono da chave
// ---------------------------------------------------------------------------

/**
 * Lê pela tela: DONO e OPERADOR da empresa do token, com o módulo dono da
 * chave contratado.
 *
 * @param {TenantContext} contexto
 * @param {string} chave
 */
export async function obterConfiguracaoDaEmpresa(contexto, chave) {
  await exigirChaveDaEmpresa(contexto, chave, PAPEIS_DA_CONFIGURACAO.LER);

  return obterConfiguracao(contexto.tenantId, chave);
}

/**
 * @param {TenantContext} contexto
 * @param {string} chave
 * @param {{ limite?: number }} [consulta]
 */
export async function listarHistoricoDaEmpresa(contexto, chave, consulta) {
  await exigirChaveDaEmpresa(contexto, chave, PAPEIS_DA_CONFIGURACAO.LER);

  return listarHistorico(contexto.tenantId, chave, consulta);
}

/**
 * @param {TenantContext} contexto
 * @param {string} chave
 * @param {{ valor: unknown, versaoAtual?: number }} corpo
 */
export async function salvarConfiguracaoDaEmpresa(contexto, chave, corpo) {
  await exigirChaveDaEmpresa(contexto, chave, PAPEIS_DA_CONFIGURACAO.EDITAR);

  return salvarConfiguracao(contexto.tenantId, chave, corpo.valor, atorDoContexto(contexto), {
    versaoAtual: corpo.versaoAtual,
  });
}

/**
 * @param {TenantContext} contexto
 * @param {string} chave
 * @param {{ versao: number, versaoAtual?: number }} corpo
 */
export async function restaurarVersaoDaEmpresa(contexto, chave, corpo) {
  await exigirChaveDaEmpresa(contexto, chave, PAPEIS_DA_CONFIGURACAO.EDITAR);

  return restaurarVersao(contexto.tenantId, chave, corpo.versao, atorDoContexto(contexto), {
    versaoAtual: corpo.versaoAtual,
  });
}

/**
 * Papel antes de tudo (OPERADOR não descobre nada ao tentar editar), depois a
 * chave e o módulo dono contratado.
 *
 * @param {TenantContext} contexto
 * @param {string} chave
 * @param {readonly string[]} papeis
 */
async function exigirChaveDaEmpresa(contexto, chave, papeis) {
  exigirPapel(contexto, papeis);

  const { modulo } = exigirDefinicao(chave);

  if (!(await moduloAtivo(contexto.tenantId, modulo))) {
    throw new AppError({
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: ERROR_CODES.MODULE_NOT_ENABLED,
      message: 'Esta configuração é de um módulo que a empresa não contratou.',
      details: { moduleKey: modulo },
    });
  }
}

/**
 * @param {Pick<TenantContext, 'tenantId' | 'role'>} contexto
 * @param {readonly string[]} papeis
 */
export function exigirPapel(contexto, papeis) {
  if (!contexto.tenantId || ![ROLES.DONO, ROLES.OPERADOR].includes(contexto.role)) {
    throw proibido(MENSAGENS_DA_CONFIGURACAO.SO_DA_EMPRESA);
  }

  if (!papeis.includes(contexto.role)) {
    throw proibido(MENSAGENS_DA_CONFIGURACAO.SO_DONO_EDITA);
  }
}

/** @param {TenantContext} contexto @returns {Ator} */
function atorDoContexto(contexto) {
  return {
    tenantId: contexto.tenantId,
    usuarioId: contexto.userId,
    papel: contexto.role,
    origem: 'usuario',
  };
}

// ---------------------------------------------------------------------------
// Regras comuns
// ---------------------------------------------------------------------------

/**
 * Só o DONO (pessoa) ou o sistema (job, reconcile) grava. O bot nunca: a
 * configuração é o que limita o próprio bot.
 *
 * @param {string} tenantId
 * @param {Ator} ator
 */
function exigirQuemEdita(tenantId, ator) {
  if (ator.tenantId !== tenantId) {
    throw proibido(MENSAGENS_DA_CONFIGURACAO.SO_DA_EMPRESA);
  }

  if (ator.origem === 'sistema') {
    return;
  }

  if (ator.origem !== 'usuario' || !PAPEIS_DA_CONFIGURACAO.EDITAR.includes(ator.papel)) {
    throw proibido(MENSAGENS_DA_CONFIGURACAO.SO_DONO_EDITA);
  }
}

/**
 * @param {string} chave
 * @returns {{ modulo: string, definicao: ChaveDeConfiguracao }}
 */
function exigirDefinicao(chave) {
  const achada = acharChaveDeConfiguracao(chave);

  if (!achada) {
    throw new AppError({
      statusCode: HTTP_STATUS.NOT_FOUND,
      code: ERROR_CODES.RESOURCE_NOT_FOUND,
      message: MENSAGENS_DA_CONFIGURACAO.NAO_ENCONTRADA,
      details: { chave },
    });
  }

  return achada;
}

/**
 * @param {ChaveDeConfiguracao} definicao
 * @param {unknown} valor
 */
function validarValor(definicao, valor) {
  const resultado = definicao.esquema.safeParse(valor);

  if (resultado.success) {
    return resultado.data;
  }

  /** @type {Record<string, string[]>} */
  const fields = {};

  for (const issue of resultado.error.issues) {
    const campo = ['valor', ...issue.path].join('.');

    fields[campo] ??= [];
    fields[campo].push(issue.message);
  }

  throw new AppError({
    statusCode: HTTP_STATUS.BAD_REQUEST,
    code: ERROR_CODES.VALIDATION_ERROR,
    message: MENSAGENS_DA_CONFIGURACAO.VALOR_INVALIDO,
    fields,
  });
}

/** @param {number} versaoEmVigor */
function erroDeConflito(versaoEmVigor) {
  return new AppError({
    statusCode: HTTP_STATUS.CONFLICT,
    code: ERROR_CODES.RESOURCE_CONFLICT,
    message: MENSAGENS_DA_CONFIGURACAO.CONFLITO,
    details: { versaoAtual: versaoEmVigor },
  });
}

/** @param {string} mensagem */
function proibido(mensagem) {
  return new AppError({
    statusCode: HTTP_STATUS.FORBIDDEN,
    code: ERROR_CODES.FORBIDDEN,
    message: mensagem,
  });
}

/**
 * Cópia profunda de um valor de configuração (sempre JSON: é o que vai ao banco).
 *
 * @template T
 * @param {T} valor
 * @returns {T}
 */
function copiaJson(valor) {
  return JSON.parse(JSON.stringify(valor));
}

/** @param {Date | string} data Data do banco ou ISO vindo do cache. */
function emIso(data) {
  return new Date(data).toISOString();
}
