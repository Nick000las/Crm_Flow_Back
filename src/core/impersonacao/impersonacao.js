/**
 * @file Impersonação do suporte (M4 da sprint de negócio): o MASTER pede, o DONO aprova ou
 * recusa, a sessão vale pelo modo e pela duração aprovados e cada requisição dela vai para a
 * trilha que o DONO lê.
 */
import { cacheDel, lerComCache } from '#core/cache/cache.js';
import { getAdminClient } from '#core/db/tenantClient.js';
import { AppError, erroDeValidacao, erroNaoEncontrado } from '#core/errors/app-error.js';
import { criarNotificacoes, donosAtivosDoTenant } from '#core/notificacoes/notificacoes.js';
import { modulosSensiveisNaImpersonacao } from '#core/registry/modules.js';
import { exigirAcessoDoUsuario, statusDoTenant } from '#core/tenant/status-acesso.js';
import { garantirUsuarioSuporte } from '#core/tenant/usuario-bot.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { ESTADO_IMPERSONACAO, LIMITES_IMPERSONACAO, USUARIO_SUPORTE } from './constants.js';
import {
  buscarImpersonacao,
  encerrarImpersonacao as encerrarNoBanco,
  inserirAcao,
  inserirPedido,
  listarAcoes,
  listarImpersonacoes,
  responderPedido,
  tenantDaImpersonacao,
} from './impersonacao.repository.js';
import { estadoEfetivo, respostaDoDono, segundosDoToken } from './regras.js';

/**
 * Decisões do dono (11/12): só o MASTER pede (motivo, modo, até 24 h); o
 * DONO é avisado no sino e aprova reduzindo ou recusa; o pedido sem
 * resposta expira em 24 h; a sessão expira sozinha e o DONO revoga quando
 * quiser; o suporte age como "Suporte Matiz"; o DONO vê a trilha.
 *
 * @typedef {import('./impersonacao.repository.js').LinhaImpersonacao} LinhaImpersonacao
 */

const AVISO = Object.freeze({
  MODULO: 'core',
  TIPO: 'impersonacao_pedida',
  TITULO: 'O suporte da Matiz pediu acesso à sua conta',
});

/** @param {string} id */
const chaveSessao = (id) => `impersonacao:sessao:${id}`;

/**
 * @param {LinhaImpersonacao} linha
 * @param {Date} [agora]
 */
function formatar(linha, agora = new Date()) {
  return {
    id: linha.id,
    tenantId: linha.tenant_id,
    estado: estadoEfetivo({ estado: linha.estado, expiraEm: linha.expira_em }, agora),
    motivo: linha.motivo,
    modoPedido: linha.modo_pedido,
    duracaoPedidaMinutos: linha.duracao_pedida_minutos,
    modo: linha.modo,
    duracaoMinutos: linha.duracao_minutos,
    modulosSensiveisPedidos: linha.modulos_sensiveis_pedidos,
    modulosSensiveis: linha.modulos_sensiveis,
    solicitante: { usuarioId: linha.solicitante_usuario_id, email: linha.solicitante_email },
    respondidoPor: linha.respondido_por,
    respondidoEm: linha.respondido_em?.toISOString() ?? null,
    expiraEm: linha.expira_em.toISOString(),
    encerradoEm: linha.encerrado_em?.toISOString() ?? null,
    criadoEm: linha.criado_em.toISOString(),
  };
}

/** @param {string} code @param {string} message */
const conflito = (code, message) =>
  new AppError({ statusCode: HTTP_STATUS.CONFLICT, code, message });

const naoEncontrada = () => erroNaoEncontrado('Pedido de acesso não encontrado');

/**
 * @param {string} tenantId
 * @param {string} id
 */
async function exigirImpersonacao(tenantId, id) {
  const linha = await buscarImpersonacao(tenantId, id);

  if (!linha) {
    throw naoEncontrada();
  }

  return linha;
}

/**
 * Para as rotas do MASTER, que chegam só pelo id.
 *
 * @param {string} id
 */
async function exigirPeloId(id) {
  const tenantId = await tenantDaImpersonacao(id);

  if (!tenantId) {
    throw naoEncontrada();
  }

  return exigirImpersonacao(tenantId, id);
}

/**
 * O MASTER pede acesso. 409 se o tenant já tem um pedido pendente ou uma
 * sessão aprovada no prazo; os DONOs ativos são avisados no sino. Os módulos
 * sensíveis (o financeiro) vêm à parte, só os que o contrato marca como tal.
 *
 * @param {{
 *   tenantId: string, masterId: string, motivo: string, modo: string, duracaoMinutos: number,
 *   modulosSensiveis?: string[],
 * }} pedido
 */
export async function solicitarImpersonacao({
  tenantId,
  masterId,
  motivo,
  modo,
  duracaoMinutos,
  modulosSensiveis = [],
}) {
  const sensiveis = modulosSensiveisNaImpersonacao();
  const pedidos = [...new Set(modulosSensiveis)];
  const invalido = pedidos.find((moduleKey) => !sensiveis.includes(moduleKey));

  if (invalido) {
    throw erroDeValidacao(
      'modulosSensiveis',
      `O módulo "${invalido}" não é pedido à parte (pedíveis: ${sensiveis.join(', ') || 'nenhum'})`,
    );
  }

  const master = await getAdminClient().usuario.findUnique({
    where: { id: masterId },
    select: { email: true },
  });

  if (!master) {
    throw new AppError({
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: ERROR_CODES.FORBIDDEN,
      message: 'Usuário MASTER não encontrado',
    });
  }

  const linha = await inserirPedido(tenantId, {
    solicitanteId: masterId,
    solicitanteEmail: master.email,
    motivo,
    modo,
    duracaoMinutos,
    modulosSensiveis: pedidos,
    expiraEm: new Date(Date.now() + LIMITES_IMPERSONACAO.PEDIDO_VALIDADE_MS),
  });

  if (!linha) {
    throw conflito(
      ERROR_CODES.IMPERSONACAO_EM_ANDAMENTO,
      'Já existe um pedido de acesso pendente ou uma sessão ativa nesta conta',
    );
  }

  const donos = await donosAtivosDoTenant(tenantId);

  await criarNotificacoes(
    tenantId,
    donos.map((usuarioId) => ({
      usuarioId,
      modulo: AVISO.MODULO,
      tipo: AVISO.TIPO,
      titulo: AVISO.TITULO,
      corpo: motivo,
      dados: { impersonacaoId: linha.id, modo, duracaoMinutos, modulosSensiveis: pedidos },
      chaveDedup: `${AVISO.TIPO}:${linha.id}`,
    })),
  );

  return formatar(linha);
}

/** @param {string} tenantId */
export async function listarDoTenant(tenantId) {
  const agora = new Date();

  return (await listarImpersonacoes(tenantId)).map((linha) => formatar(linha, agora));
}

/**
 * O DONO aprova (o pedido ou menos) ou recusa. 409 se o pedido não está
 * mais pendente.
 *
 * @param {{
 *   tenantId: string, id: string, donoId: string, aprovar: boolean, modo?: string,
 *   duracaoMinutos?: number, modulosSensiveis?: string[],
 * }} resposta
 */
export async function responderImpersonacao({ tenantId, id, donoId, aprovar, ...ajuste }) {
  const pedido = await exigirImpersonacao(tenantId, id);
  const aprovado = aprovar
    ? respostaDoDono(
        {
          modoPedido: pedido.modo_pedido,
          duracaoPedidaMinutos: pedido.duracao_pedida_minutos,
          modulosSensiveisPedidos: pedido.modulos_sensiveis_pedidos,
        },
        ajuste,
      )
    : { modo: null, duracaoMinutos: null, modulosSensiveis: null };
  const linha = await responderPedido(tenantId, id, { aprovar, ...aprovado, donoId });

  if (!linha) {
    throw conflito(ERROR_CODES.RESOURCE_CONFLICT, 'Este pedido de acesso não está mais pendente');
  }

  return formatar(linha);
}

/**
 * Leva de `de` para `para` e invalida a sessão em cache: a próxima
 * requisição do token já cai.
 *
 * @param {string} tenantId
 * @param {string} id
 * @param {{ de: string, para: string, por: string, mensagem: string }} mudanca
 */
async function encerrar(tenantId, id, { de, para, por, mensagem }) {
  await exigirImpersonacao(tenantId, id);

  const linha = await encerrarNoBanco(tenantId, id, { de, para, por });

  await cacheDel(chaveSessao(id));

  if (!linha) {
    throw conflito(ERROR_CODES.RESOURCE_CONFLICT, mensagem);
  }

  return formatar(linha);
}

/** O DONO revoga a sessão aprovada. */
export function revogarImpersonacao({ tenantId, id, donoId }) {
  return encerrar(tenantId, id, {
    de: ESTADO_IMPERSONACAO.APROVADA,
    para: ESTADO_IMPERSONACAO.REVOGADA,
    por: donoId,
    mensagem: 'Não há sessão ativa para revogar',
  });
}

/** O MASTER cancela o pedido ainda pendente. */
export async function cancelarImpersonacao({ id, masterId }) {
  const linha = await exigirPeloId(id);

  return encerrar(linha.tenant_id, id, {
    de: ESTADO_IMPERSONACAO.PENDENTE,
    para: ESTADO_IMPERSONACAO.CANCELADA,
    por: masterId,
    mensagem: 'Este pedido de acesso não está mais pendente',
  });
}

/** O MASTER encerra a sessão antes do fim. */
export async function encerrarImpersonacao({ id, masterId }) {
  const linha = await exigirPeloId(id);

  return encerrar(linha.tenant_id, id, {
    de: ESTADO_IMPERSONACAO.APROVADA,
    para: ESTADO_IMPERSONACAO.ENCERRADA,
    por: masterId,
    mensagem: 'Não há sessão ativa para encerrar',
  });
}

/** @param {string} id */
export async function buscarParaMaster(id) {
  return formatar(await exigirPeloId(id));
}

/**
 * Contexto do token da sessão, para o MASTER que pediu e só com a
 * aprovação vigente. O token leva o id do "Suporte Matiz" com o papel DONO;
 * o que ele pode fazer é decidido a cada requisição (`conferirSessao`).
 *
 * @param {{ id: string, masterId: string }} pedido
 */
export async function abrirSessao({ id, masterId }) {
  const linha = await exigirPeloId(id);
  const agora = new Date();

  if (linha.solicitante_usuario_id !== masterId) {
    throw new AppError({
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: ERROR_CODES.FORBIDDEN,
      message: 'Só o MASTER que pediu abre esta sessão',
    });
  }

  if (estadoEfetivo({ estado: linha.estado, expiraEm: linha.expira_em }, agora) !==
    ESTADO_IMPERSONACAO.APROVADA) {
    throw conflito(ERROR_CODES.IMPERSONACAO_NAO_APROVADA, 'Este acesso não está aprovado');
  }

  // Tenant suspenso ou cancelado não abre sessão (M1: bloqueia tudo).
  exigirAcessoDoUsuario({ role: ROLES.DONO, tenant: { status: await statusDoTenant(linha.tenant_id) } });

  const segundos = segundosDoToken(linha.expira_em, agora);

  // Menos de 1 s: o token sairia sem validade útil (ou sem `exp`).
  if (segundos < 1) {
    throw conflito(ERROR_CODES.IMPERSONACAO_NAO_APROVADA, 'Este acesso expira em instantes');
  }

  const userId = await garantirUsuarioSuporte(linha.tenant_id);
  const modo = /** @type {string} */ (linha.modo);

  return {
    tenantContext: {
      tenantId: linha.tenant_id,
      userId,
      role: /** @type {'DONO'} */ (ROLES.DONO),
      impersonacao: { id, modo, masterId },
    },
    segundos,
    expiraEm: linha.expira_em.toISOString(),
    modo,
  };
}

const sessaoEncerrada = () =>
  new AppError({
    statusCode: HTTP_STATUS.UNAUTHORIZED,
    code: ERROR_CODES.IMPERSONACAO_ENCERRADA,
    message: 'A sessão de suporte terminou',
  });

/**
 * Conferida a cada requisição do token (`authenticateHook`): a sessão
 * continua aprovada, no prazo, no mesmo tenant, e o tenant não está
 * bloqueado. Cache curto; revogar e encerrar invalidam na hora. Devolve
 * também os módulos sensíveis concedidos (nenhum, se o registro não os tem).
 *
 * @param {{ id: string, tenantId: string }} sessao
 * @returns {Promise<{ expiraEm: string, modulosSensiveis: string[] }>}
 */
export async function conferirSessao({ id, tenantId }) {
  const registro = await lerComCache(
    chaveSessao(id),
    LIMITES_IMPERSONACAO.CACHE_SESSAO_SEGUNDOS,
    async () => {
      const linha = await buscarImpersonacao(tenantId, id);

      return (
        linha && {
          estado: linha.estado,
          expiraEm: linha.expira_em.toISOString(),
          modulosSensiveis: linha.modulos_sensiveis ?? [],
        }
      );
    },
  );

  if (
    !registro ||
    estadoEfetivo({ estado: registro.estado, expiraEm: new Date(registro.expiraEm) }, new Date()) !==
      ESTADO_IMPERSONACAO.APROVADA
  ) {
    throw sessaoEncerrada();
  }

  try {
    exigirAcessoDoUsuario({ role: ROLES.DONO, tenant: { status: await statusDoTenant(tenantId) } });
  } catch {
    throw sessaoEncerrada();
  }

  // Registro em cache de antes da mudança: sem módulo sensível (falha fechada).
  return { expiraEm: registro.expiraEm, modulosSensiveis: registro.modulosSensiveis ?? [] };
}

/**
 * Uma linha da trilha. Nunca a query string nem o corpo (podem ter dado
 * pessoal): só o padrão da rota e os parâmetros dela (ids).
 *
 * @param {import('#core/types/module.js').TenantContext} ctx
 * @param {{ metodo: string, rota: string, parametros: object, statusCode: number }} acao
 */
export function registrarAcao(ctx, acao) {
  return inserirAcao(ctx.tenantId, {
    impersonacaoId: /** @type {NonNullable<typeof ctx.impersonacao>} */ (ctx.impersonacao).id,
    ...acao,
  });
}

/**
 * Trilha de uma impersonação do tenant, com o pedido (quem pediu).
 *
 * @param {string} tenantId
 * @param {string} id
 * @param {{ pagina: number, tamanho: number }} paginacao
 */
export async function trilhaDaImpersonacao(tenantId, id, { pagina, tamanho }) {
  const impersonacao = formatar(await exigirImpersonacao(tenantId, id));
  const { itens, total } = await listarAcoes(tenantId, id, {
    limite: tamanho,
    offset: (pagina - 1) * tamanho,
  });

  return {
    impersonacao,
    itens: itens.map((item) => ({
      id: item.id,
      metodo: item.metodo,
      rota: item.rota,
      parametros: item.parametros,
      statusCode: item.status_code,
      criadoEm: item.criado_em.toISOString(),
    })),
    total,
    pagina,
    tamanho,
  };
}

/**
 * Trilha pelo id, para o MASTER.
 *
 * @param {string} id
 * @param {{ pagina: number, tamanho: number }} paginacao
 */
export async function trilhaParaMaster(id, paginacao) {
  const tenantId = await tenantDaImpersonacao(id);

  if (!tenantId) {
    throw naoEncontrada();
  }

  return trilhaDaImpersonacao(tenantId, id, paginacao);
}

/**
 * Dados de conta da sessão de suporte (`/me`, `/auth/settings`): o "Suporte
 * Matiz" é inativo e sem e-mail de verdade, então não sai do banco.
 */
export function ajustesDaSessaoDeSuporte() {
  return {
    nome: USUARIO_SUPORTE.NOME,
    email: null,
    role: /** @type {'DONO'} */ (ROLES.DONO),
    mfaAtivo: false,
  };
}

const TAMANHO_MAX_ROTA = 300;

/**
 * O que vai para a trilha a partir da requisição: o padrão da rota e os
 * parâmetros de caminho (ids), nunca a query string nem o corpo.
 *
 * @param {{ method: string, routeOptions?: { url?: string }, params?: unknown }} req
 * @param {number} statusCode
 */
export function acaoDaRequisicao(req, statusCode) {
  const parametros = Object.fromEntries(
    Object.entries(/** @type {Record<string, unknown>} */ (req.params ?? {})).filter(
      ([, valor]) => typeof valor === 'string',
    ),
  );

  return {
    metodo: req.method,
    rota: (req.routeOptions?.url ?? 'desconhecida').slice(0, TAMANHO_MAX_ROTA),
    parametros,
    statusCode,
  };
}
