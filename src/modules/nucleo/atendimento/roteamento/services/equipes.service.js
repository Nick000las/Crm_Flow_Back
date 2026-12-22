/**
 * @file Equipes do atendimento (S3-C01, S3-C03): a tela do dono (ligar o roteamento, limite padrão,
 * filas e membros, limite por atendente), a presença de cada atendente (disponível ou ausente) e as
 * filas do filtro do inbox. A autorização por papel é da rota; aqui ficam as regras.
 * @layer service
 */
import { erroDeConflito, erroDeValidacao, erroNaoEncontrado } from '#core/errors/app-error.js';

import {
  apagarFila,
  atualizarFila,
  buscarFila,
  contarFilas,
  criarFila,
  filtrarQuemPodeReceber,
  gravarConfigDoRoteamento,
  gravarLimiteDoAtendente,
  gravarPresenca,
  lerConfigDoRoteamento,
  listarAtendentes,
  listarFilas,
  listarFilasParaFiltro,
} from '../adapters/roteamento.repository.js';
import {
  AVISO_ACIMA_DO_LIMITE,
  LIMITES_DO_ROTEAMENTO,
  MENSAGENS_DO_ROTEAMENTO as M,
  NOME_DA_FILA_PADRAO,
  PAPEIS_COM_PRESENCA,
} from '../constants.js';
import { disponivelAgora, limiteEfetivo } from '../regras.js';
import { dentroDoHorarioDeAtendimento } from './roteamento.service.js';

/** @typedef {{ tenantId: string, userId: string, role: string }} Leitor */

/** @param {Date | string | null | undefined} data */
const emIso = (data) => (data ? new Date(data).toISOString() : null);

/**
 * O atendente na resposta: presença marcada, disponível agora (marca e horário), limite próprio e
 * o que vale, e a carga.
 *
 * @param {import('../adapters/roteamento.repository.js').Atendente} atendente
 * @param {{ dentroDoHorario: boolean, limitePadrao: number | null }} contexto
 */
function atendenteDaResposta(atendente, { dentroDoHorario, limitePadrao }) {
  const limite = limiteEfetivo(atendente, limitePadrao);

  return {
    usuarioId: atendente.usuarioId,
    nome: atendente.nome,
    papel: atendente.papel,
    disponivel: atendente.disponivel,
    disponivelAgora: disponivelAgora(atendente, dentroDoHorario),
    presencaEm: emIso(atendente.presencaEm),
    limite: atendente.limite,
    limiteEfetivo: limite,
    abertas: atendente.abertas,
    noLimite: limite !== null && atendente.abertas >= limite,
  };
}

/**
 * GET /atendimento/roteamento (DONO e MASTER): tudo o que a tela do dono mostra.
 *
 * @param {Leitor} leitor
 */
export async function obterPainelDoRoteamento(leitor) {
  const { tenantId } = leitor;
  const [config, filas, atendentes, dentroDoHorario] = await Promise.all([
    lerConfigDoRoteamento(tenantId),
    listarFilas(tenantId),
    listarAtendentes(tenantId),
    dentroDoHorarioDeAtendimento(tenantId),
  ]);
  const contexto = { dentroDoHorario, limitePadrao: config.limitePadrao };

  return {
    ativo: config.ativo,
    limitePadrao: config.limitePadrao,
    dentroDoHorario,
    filas: filas.map((fila) => ({
      id: fila.id,
      nome: fila.nome,
      padrao: fila.padrao,
      membros: fila.membros,
      semDono: fila.semDono,
    })),
    atendentes: atendentes.map((atendente) => atendenteDaResposta(atendente, contexto)),
    limites: {
      nomeDaFila: LIMITES_DO_ROTEAMENTO.NOME_DA_FILA,
      filas: LIMITES_DO_ROTEAMENTO.FILAS_POR_TENANT,
      membrosPorFila: LIMITES_DO_ROTEAMENTO.MEMBROS_POR_FILA,
      limiteMinimo: LIMITES_DO_ROTEAMENTO.LIMITE_MINIMO,
      limiteMaximo: LIMITES_DO_ROTEAMENTO.LIMITE_MAXIMO,
    },
  };
}

/**
 * PUT /atendimento/roteamento (DONO): liga ou desliga e o limite padrão. Ligar pela primeira vez
 * cria a fila padrão com os DONOs e OPERADORes ativos. Desligar não mexe em nenhuma conversa.
 *
 * @param {Leitor} leitor
 * @param {{ ativo: boolean, limitePadrao: number | null }} entrada
 */
export async function definirRoteamento(leitor, { ativo, limitePadrao }) {
  await gravarConfigDoRoteamento(leitor.tenantId, {
    ativo,
    limitePadrao,
    usuarioId: leitor.userId,
    nomeDaPadrao: NOME_DA_FILA_PADRAO,
  });

  return obterPainelDoRoteamento(leitor);
}

/**
 * Os membros têm de ser atendentes ativos (DONO ou OPERADOR) deste tenant; senão 400.
 *
 * @param {string} tenantId
 * @param {string[]} membros
 */
async function exigirMembrosValidos(tenantId, membros) {
  const unicos = [...new Set(membros)];

  if (unicos.length > LIMITES_DO_ROTEAMENTO.MEMBROS_POR_FILA) {
    throw erroDeValidacao('membros', M.MEMBROS_DEMAIS);
  }

  if (unicos.length === 0) {
    return unicos;
  }

  const validos = await filtrarQuemPodeReceber(tenantId, unicos);

  if (validos.length !== unicos.length) {
    throw erroDeValidacao('membros', M.MEMBRO_INVALIDO);
  }

  return unicos;
}

/**
 * POST /atendimento/filas (DONO).
 *
 * @param {Leitor} leitor
 * @param {{ nome: string, membros: string[] }} entrada
 */
export async function criarFilaDoTenant(leitor, { nome, membros }) {
  const { tenantId } = leitor;

  if ((await contarFilas(tenantId)) >= LIMITES_DO_ROTEAMENTO.FILAS_POR_TENANT) {
    throw erroDeConflito('nome', M.FILAS_DEMAIS);
  }

  const validos = await exigirMembrosValidos(tenantId, membros);
  const { repetido } = await criarFila(tenantId, { nome, membros: validos });

  if (repetido) {
    throw erroDeConflito('nome', M.NOME_REPETIDO);
  }

  return obterPainelDoRoteamento(leitor);
}

/**
 * PATCH /atendimento/filas/:filaId (DONO): nome e/ou membros.
 *
 * @param {Leitor} leitor
 * @param {string} filaId
 * @param {{ nome?: string, membros?: string[] }} entrada
 */
export async function atualizarFilaDoTenant(leitor, filaId, { nome, membros }) {
  const { tenantId } = leitor;
  const validos = membros === undefined ? undefined : await exigirMembrosValidos(tenantId, membros);
  const { encontrada, repetido } = await atualizarFila(tenantId, filaId, {
    nome,
    membros: validos,
  });

  if (!encontrada) {
    throw erroNaoEncontrado(M.FILA_NAO_ENCONTRADA);
  }

  if (repetido) {
    throw erroDeConflito('nome', M.NOME_REPETIDO);
  }

  return obterPainelDoRoteamento(leitor);
}

/**
 * DELETE /atendimento/filas/:filaId (DONO): a padrão não sai (409). As conversas da fila ficam
 * sem fila e continuam com quem estão.
 *
 * @param {Leitor} leitor
 * @param {string} filaId
 */
export async function apagarFilaDoTenant(leitor, filaId) {
  const fila = await buscarFila(leitor.tenantId, filaId);

  if (!fila) {
    throw erroNaoEncontrado(M.FILA_NAO_ENCONTRADA);
  }

  if (fila.padrao) {
    throw erroDeConflito('filaId', M.PADRAO_NAO_SAI);
  }

  await apagarFila(leitor.tenantId, filaId);

  return obterPainelDoRoteamento(leitor);
}

/**
 * PUT /atendimento/atendentes/:usuarioId/limite (DONO): o limite próprio (`null` = o padrão).
 *
 * @param {Leitor} leitor
 * @param {string} usuarioId
 * @param {{ limite: number | null }} entrada
 */
export async function definirLimiteDoAtendente(leitor, usuarioId, { limite }) {
  const [valido] = await filtrarQuemPodeReceber(leitor.tenantId, [usuarioId]);

  if (!valido) {
    throw erroNaoEncontrado(M.ATENDENTE_INVALIDO);
  }

  await gravarLimiteDoAtendente(leitor.tenantId, { usuarioId, limite });

  return obterPainelDoRoteamento(leitor);
}

/**
 * GET /atendimento/presenca: a presença de quem pede e o que vale agora. `podeMarcar` é falso
 * para o MASTER (só lê). Sem o roteamento ligado a marca não tem efeito (a tela esconde).
 *
 * @param {Leitor} leitor
 */
export async function obterMinhaPresenca(leitor) {
  const { tenantId, userId } = leitor;
  const [config, [eu], dentroDoHorario] = await Promise.all([
    lerConfigDoRoteamento(tenantId),
    listarAtendentes(tenantId, { usuarioIds: [userId] }),
    dentroDoHorarioDeAtendimento(tenantId),
  ]);
  const limite = eu ? limiteEfetivo(eu, config.limitePadrao) : null;

  return {
    roteamentoAtivo: config.ativo,
    podeMarcar: Boolean(eu) && PAPEIS_COM_PRESENCA.includes(leitor.role),
    disponivel: eu?.disponivel ?? false,
    disponivelAgora: eu ? disponivelAgora(eu, dentroDoHorario) : false,
    dentroDoHorario,
    presencaEm: emIso(eu?.presencaEm),
    abertas: eu?.abertas ?? 0,
    limite,
  };
}

/**
 * PUT /atendimento/presenca (DONO e OPERADOR): marca disponível ou ausente. Ficar ausente não tira
 * nenhuma conversa de quem já a tem; só para de receber conversas novas.
 *
 * @param {Leitor} leitor
 * @param {{ disponivel: boolean }} entrada
 */
export async function definirMinhaPresenca(leitor, { disponivel }) {
  const [valido] = await filtrarQuemPodeReceber(leitor.tenantId, [leitor.userId]);

  if (!valido) {
    throw erroDeValidacao('disponivel', M.SEM_PRESENCA);
  }

  await gravarPresenca(leitor.tenantId, { usuarioId: leitor.userId, disponivel });

  return obterMinhaPresenca(leitor);
}

/**
 * GET /atendimento/filas: id e nome das filas, para o filtro do inbox (toda a equipe do inbox).
 *
 * @param {Leitor} leitor
 */
export async function listarFilasDoInbox(leitor) {
  return { itens: await listarFilasParaFiltro(leitor.tenantId) };
}

/**
 * O aviso da atribuição MANUAL que passa do limite (EQP-04: permitida, com aviso). `null` quando o
 * destino não tem limite ou ainda cabe. `abertas` já conta a conversa que acabou de receber.
 *
 * @param {string} tenantId
 * @param {string} usuarioId
 * @returns {Promise<{ codigo: string, abertas: number, limite: number } | null>}
 */
export async function avisoDeLimite(tenantId, usuarioId) {
  const [config, [atendente]] = await Promise.all([
    lerConfigDoRoteamento(tenantId),
    listarAtendentes(tenantId, { usuarioIds: [usuarioId] }),
  ]);

  if (!atendente) {
    return null;
  }

  const limite = limiteEfetivo(atendente, config.limitePadrao);

  return limite !== null && atendente.abertas > limite
    ? { codigo: AVISO_ACIMA_DO_LIMITE, abertas: atendente.abertas, limite }
    : null;
}

/**
 * A situação de cada atendente para o seletor da transferência: se o roteamento está ligado e, por
 * usuário, disponível agora, conversas abertas e o limite que vale. Só informação: a atribuição
 * manual continua livre (com aviso acima do limite).
 *
 * @param {string} tenantId
 * @returns {Promise<{ roteamentoAtivo: boolean, porUsuario: Map<string, {
 *   disponivelAgora: boolean, abertas: number, limite: number | null }> }>}
 */
export async function situacaoDosAtendentes(tenantId) {
  const config = await lerConfigDoRoteamento(tenantId);

  if (!config.ativo) {
    return { roteamentoAtivo: false, porUsuario: new Map() };
  }

  const [atendentes, dentroDoHorario] = await Promise.all([
    listarAtendentes(tenantId),
    dentroDoHorarioDeAtendimento(tenantId),
  ]);

  return {
    roteamentoAtivo: config.ativo,
    porUsuario: new Map(
      atendentes.map((atendente) => [
        atendente.usuarioId,
        {
          disponivelAgora: disponivelAgora(atendente, dentroDoHorario),
          abertas: atendente.abertas,
          limite: limiteEfetivo(atendente, config.limitePadrao),
        },
      ]),
    ),
  };
}
