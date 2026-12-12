/**
 * @file SERVICE da exportação (M5 da sprint de negócio, decisões do dono em 12/12): a
 * permissão por usuário (o DONO concede a cada OPERADOR), as colunas que o papel vê e a
 * exportação de oportunidades e tarefas. Toda exportação grava o registro antes de sair.
 */
import { registrarExportacao } from '#core/acessos/exportacoes.js';
import { AppError, erroDeValidacao, erroNaoEncontrado } from '#core/errors/app-error.js';
import { garantirFeature } from '#core/tenant/feature-flags.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  buscarOportunidadesParaExportar,
  buscarTarefasParaExportar,
  definirPermissaoDeExportar,
  listarOperadoresComPermissao,
  temPermissaoDeExportar,
} from '../adapters/crm-exportacao.repository.js';
import {
  ARQUIVOS_EXPORTACAO,
  CAMPOS_SISTEMA,
  COLUNA_DO_FILTRO_DE_OPORTUNIDADE,
  COLUNAS_EXPORTACAO,
  CRM_FEATURES,
  EXPORTACAO,
  FORMATOS_EXPORTACAO,
  ROTULO_SITUACAO_OPORTUNIDADE,
  SITUACOES_TAREFA,
  TIPOS_EXPORTACAO,
} from '../constants.js';
import { obterSchemaDoPapel } from './permissoes.service.js';
import { gerarCsv, gerarPlanilha } from './planilha.service.js';
import { pipelinesOcultos } from './visibilidade-pipeline.service.js';

/**
 * @typedef {import('#core/types/module.js').TenantContext} Contexto
 * @typedef {{ colunas?: string[], formato: string, filtro?: Record<string, unknown> }} PedidoDeExportacao
 */

/** DONO e MASTER exportam sempre; o BOT e o suporte nunca chegam aqui (rota e impersonação). */
const SEMPRE_EXPORTAM = Object.freeze([ROLES.DONO, ROLES.MASTER]);

/** @param {Contexto} ctx */
export async function podeExportar(ctx) {
  if (SEMPRE_EXPORTAM.includes(ctx.role)) {
    return true;
  }

  return ctx.role === ROLES.OPERADOR && temPermissaoDeExportar(ctx.tenantId, ctx.userId);
}

/** @param {Contexto} ctx */
export async function exigirPermissaoDeExportar(ctx) {
  if (!(await podeExportar(ctx))) {
    throw new AppError({
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: ERROR_CODES.EXPORTACAO_NAO_PERMITIDA,
      message: 'Você não tem permissão para exportar. Peça ao dono da conta.',
    });
  }
}

/** @param {Record<string, any>} linha */
const permissaoParaApi = (linha) => ({
  usuarioId: linha.usuario_id,
  nome: linha.nome,
  email: linha.email,
  podeExportar: linha.criado_em !== null,
  concedidoEm: linha.criado_em?.toISOString() ?? null,
  concedidoPor: linha.concedido_por ?? null,
});

/** Os OPERADORES ativos, com a permissão de cada um (tela do DONO). @param {string} tenantId */
export async function listarPermissoesDeExportar(tenantId) {
  return (await listarOperadoresComPermissao(tenantId)).map(permissaoParaApi);
}

/**
 * Concede ou revoga. Quem não é OPERADOR ativo do tenant → 404.
 *
 * @param {Contexto} ctx  o DONO
 * @param {{ usuarioId: string, podeExportar: boolean }} mudanca
 */
export async function definirPermissao(ctx, { usuarioId, podeExportar: pode }) {
  const linha = await definirPermissaoDeExportar(ctx.tenantId, {
    usuarioId,
    podeExportar: pode,
    donoId: ctx.userId,
  });

  if (!linha) {
    throw erroNaoEncontrado('Operador não encontrado');
  }

  return permissaoParaApi(linha);
}

/**
 * Colunas de oportunidades ou tarefas que o papel vê: campo do sistema
 * desligado ou oculto tira a coluna (como `oportunidadeParaOPapel`).
 *
 * @param {string} tenantId
 * @param {string} papel
 * @param {string} tipo
 */
export async function colunasDoPapel(tenantId, papel, tipo) {
  const { campos } = await obterSchemaDoPapel(tenantId, papel);
  const ligados = new Set(campos.map((campo) => campo.chave));
  const doSistema = new Set(CAMPOS_SISTEMA.map((campo) => campo.systemKey));

  return COLUNAS_EXPORTACAO[tipo]
    .filter(({ campos: daColuna }) =>
      daColuna.every((campo) => !doSistema.has(campo) || ligados.has(campo)),
    )
    .map(({ chave, label }) => ({ chave, label }));
}

/**
 * As colunas pedidas (ou todas as visíveis), conferidas contra o papel.
 *
 * @param {{ chave: string, label: string }[]} visiveis
 * @param {string[] | undefined} pedidas
 */
function escolherColunas(visiveis, pedidas) {
  if (!pedidas) {
    return visiveis;
  }

  const porChave = new Map(visiveis.map((coluna) => [coluna.chave, coluna]));
  const desconhecidas = pedidas.filter((chave) => !porChave.has(chave));

  if (desconhecidas.length > 0) {
    throw new AppError({
      statusCode: HTTP_STATUS.BAD_REQUEST,
      code: ERROR_CODES.VALIDATION_ERROR,
      message: 'Há colunas que não podem ser exportadas',
      fields: { colunas: desconhecidas.map((chave) => `"${chave}" não é uma coluna disponível`) },
    });
  }

  return pedidas.map((chave) => /** @type {{ chave: string, label: string }} */ (porChave.get(chave)));
}

/**
 * Filtro que revelaria coluna que o papel não vê (ex.: etapa com o status
 * oculto) → 400, como a coluna pedida.
 *
 * @param {string} tipo
 * @param {Record<string, unknown>} filtro
 * @param {{ chave: string }[]} visiveis
 */
function exigirFiltroVisivel(tipo, filtro, visiveis) {
  if (tipo !== TIPOS_EXPORTACAO.OPORTUNIDADES) {
    return;
  }

  const chaves = new Set(visiveis.map((coluna) => coluna.chave));
  const ocultos = Object.entries(COLUNA_DO_FILTRO_DE_OPORTUNIDADE)
    .filter(([filtroChave, coluna]) => filtro[filtroChave] !== undefined && !chaves.has(coluna))
    .map(([filtroChave]) => filtroChave);

  if (ocultos.length > 0) {
    throw new AppError({
      statusCode: HTTP_STATUS.BAD_REQUEST,
      code: ERROR_CODES.VALIDATION_ERROR,
      message: 'Há filtros por campos que você não vê',
      fields: Object.fromEntries(ocultos.map((chave) => [chave, ['Campo não disponível']])),
    });
  }
}

/** @param {number} total */
function exigirDentroDoLimite(total) {
  if (total > EXPORTACAO.MAX_LINHAS) {
    throw erroDeValidacao(
      'filtro',
      `O filtro retorna ${total} linhas — a exportação é limitada a ${EXPORTACAO.MAX_LINHAS}. Refine o filtro.`,
    );
  }
}

/**
 * Grava o registro (sem os dados) e gera o arquivo. Usado pelas três
 * exportações, inclusive a de pessoas.
 *
 * @param {{
 *   ctx: Contexto, tipo: string, formato: string, filtro: Record<string, unknown>,
 *   colunas: string[], cabecalho: string[], linhas: unknown[][], ip?: string | null,
 * }} exportacao
 */
export async function gerarArquivoRegistrado({
  ctx,
  tipo,
  formato,
  filtro,
  colunas,
  cabecalho,
  linhas,
  ip,
}) {
  await registrarExportacao({
    tenantId: ctx.tenantId,
    usuarioId: ctx.userId,
    tipo,
    formato,
    filtro,
    colunas,
    quantidade: linhas.length,
    ip,
  });

  return formato === FORMATOS_EXPORTACAO.CSV
    ? gerarCsv(cabecalho, linhas)
    : gerarPlanilha(cabecalho, linhas, ARQUIVOS_EXPORTACAO[tipo].aba);
}

/** O valor de cada coluna, a partir da linha do banco. */
const VALORES = Object.freeze({
  [TIPOS_EXPORTACAO.OPORTUNIDADES]: Object.freeze({
    titulo: (linha) => linha.titulo,
    pessoaNome: (linha) => linha.pessoa_nome,
    pessoaEmail: (linha) => linha.pessoa_email,
    pessoaTelefone: (linha) => linha.pessoa_telefone,
    pipeline: (linha) => linha.pipeline,
    etapa: (linha) => linha.etapa,
    situacao: (linha) => ROTULO_SITUACAO_OPORTUNIDADE[linha.situacao] ?? linha.situacao,
    valor: (linha) => (linha.valor === null ? null : Number(linha.valor)),
    previsaoFechamento: (linha) => linha.previsao_fechamento,
    responsavel: (linha) => linha.responsavel,
    motivoPerda: (linha) => linha.motivo_perda,
    criadaEm: (linha) => linha.criada_em,
    ganhaEm: (linha) => linha.ganha_em,
    perdidaEm: (linha) => linha.perdida_em,
  }),
  [TIPOS_EXPORTACAO.TAREFAS]: Object.freeze({
    tipo: (linha) => linha.tipo,
    titulo: (linha) => linha.titulo,
    notas: (linha) => linha.notas,
    pessoaNome: (linha) => linha.pessoa_nome,
    agendadaPara: (linha) => linha.agendada_para,
    concluidaEm: (linha) => linha.concluida_em,
    autor: (linha) => linha.autor,
    criadaEm: (linha) => linha.criada_em,
  }),
});

const BUSCAS = Object.freeze({
  [TIPOS_EXPORTACAO.OPORTUNIDADES]: (tenantId, filtro, opcoes) =>
    buscarOportunidadesParaExportar(tenantId, filtro, opcoes),
  [TIPOS_EXPORTACAO.TAREFAS]: (tenantId, filtro, opcoes) =>
    buscarTarefasParaExportar(tenantId, filtro, {
      ...opcoes,
      concluida: SITUACOES_TAREFA.CONCLUIDA,
    }),
});

/**
 * Oportunidades ou tarefas do que o usuário vê, como planilha. A permissão
 * é conferida antes, na rota (`exigirPermissaoDeExportar`).
 *
 * @param {Contexto} ctx
 * @param {string} tipo  `oportunidades` ou `tarefas`
 * @param {PedidoDeExportacao} pedido
 * @param {{ ip?: string | null }} [origem]
 */
export async function exportarRegistros(ctx, tipo, pedido, { ip = null } = {}) {
  const { tenantId, role } = ctx;
  const filtro = pedido.filtro ?? {};

  if (tipo === TIPOS_EXPORTACAO.TAREFAS) {
    await garantirFeature(tenantId, CRM_FEATURES.ATIVIDADES);
  }

  if (pedido.formato === FORMATOS_EXPORTACAO.CSV) {
    await garantirFeature(tenantId, CRM_FEATURES.MASSA);
  }

  const visiveis = await colunasDoPapel(tenantId, role, tipo);

  exigirFiltroVisivel(tipo, filtro, visiveis);

  const colunas = escolherColunas(visiveis, pedido.colunas);
  const { itens, total } = await BUSCAS[tipo](tenantId, filtro, {
    ocultos: await pipelinesOcultos(tenantId, role),
    limite: EXPORTACAO.MAX_LINHAS,
  });

  exigirDentroDoLimite(total);

  const valores = VALORES[tipo];

  return gerarArquivoRegistrado({
    ctx,
    tipo,
    formato: pedido.formato,
    filtro,
    colunas: colunas.map((coluna) => coluna.chave),
    cabecalho: colunas.map((coluna) => coluna.label),
    linhas: itens.map((linha) => colunas.map((coluna) => valores[coluna.chave](linha) ?? null)),
    ip,
  });
}
