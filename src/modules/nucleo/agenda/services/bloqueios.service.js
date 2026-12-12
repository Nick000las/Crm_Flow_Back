/**
 * @file SERVICE: bloqueios da agenda (férias, feriados e pontuais). Sem recurso, o bloqueio vale
 * para a empresa inteira; com unidade, vale também para os profissionais e salas dela.
 */
import {
  atualizarBloqueio,
  buscarBloqueio,
  criarBloqueio as criarBloqueioRepository,
  listarBloqueios as listarBloqueiosRepository,
  removerBloqueio as removerBloqueioRepository,
} from '../adapters/agenda-bloqueios.repository.js';
import { buscarRecurso } from '../adapters/agenda-recursos.repository.js';
import {
  erroBloqueioNaoEncontrado,
  erroPeriodoInvalido,
  erroRecursoDoBloqueioInvalido,
} from './erros.js';
import { deslocamentoDaPagina, montarPagina } from './paginacao.js';

/**
 * @typedef {object} BloqueioDaAgenda
 * @property {string} id
 * @property {string | null} recursoId  `null` = a empresa inteira
 * @property {'ferias' | 'feriado' | 'pontual'} tipo
 * @property {string | null} motivo
 * @property {string} inicio  ISO 8601 em UTC
 * @property {string} fim  ISO 8601 em UTC
 * @property {string} criadoEm
 * @property {string} atualizadoEm
 */

/**
 * @param {import('../adapters/agenda-bloqueios.repository.js').BloqueioRow} linha
 * @returns {BloqueioDaAgenda}
 */
export function formatarBloqueio(linha) {
  return {
    id: linha.id,
    recursoId: linha.recurso_id,
    tipo: linha.tipo,
    motivo: linha.motivo,
    inicio: new Date(linha.inicio).toISOString(),
    fim: new Date(linha.fim).toISOString(),
    criadoEm: new Date(linha.created_at).toISOString(),
    atualizadoEm: new Date(linha.updated_at).toISOString(),
  };
}

async function garantirRecurso(tenantId, recursoId) {
  if (recursoId && !(await buscarRecurso(tenantId, recursoId))) {
    throw erroRecursoDoBloqueioInvalido();
  }
}

/**
 * Uma página de bloqueios, do mais recente para o mais antigo.
 *
 * @param {string} tenantId
 * @param {{ recursoId?: string, tipo?: string, de?: Date, ate?: Date, pagina: number,
 *   porPagina: number }} filtro
 */
export async function listarBloqueios(tenantId, { pagina, porPagina, ...filtro }) {
  const linhas = await listarBloqueiosRepository(tenantId, {
    ...filtro,
    limite: porPagina,
    deslocamento: deslocamentoDaPagina({ pagina, porPagina }),
  });

  return montarPagina(linhas, { pagina, porPagina }, formatarBloqueio);
}

/**
 * @param {string} tenantId
 * @param {string} bloqueioId
 * @returns {Promise<BloqueioDaAgenda>}
 */
export async function obterBloqueio(tenantId, bloqueioId) {
  const linha = await buscarBloqueio(tenantId, bloqueioId);

  if (!linha) {
    throw erroBloqueioNaoEncontrado();
  }

  return formatarBloqueio(linha);
}

/**
 * @param {string} tenantId
 * @param {{ recursoId: string | null, tipo: string, motivo: string | null, inicio: Date,
 *   fim: Date }} dados
 * @returns {Promise<BloqueioDaAgenda>}
 */
export async function criarBloqueio(tenantId, dados) {
  await garantirRecurso(tenantId, dados.recursoId);

  return formatarBloqueio(await criarBloqueioRepository(tenantId, dados));
}

/**
 * Altera só o que veio; o período final precisa continuar com fim depois do início.
 *
 * @param {string} tenantId
 * @param {string} bloqueioId
 * @param {{ recursoId?: string | null, tipo?: string, motivo?: string | null, inicio?: Date,
 *   fim?: Date }} mudancas
 * @returns {Promise<BloqueioDaAgenda>}
 */
export async function editarBloqueio(tenantId, bloqueioId, mudancas) {
  const atual = await buscarBloqueio(tenantId, bloqueioId);

  if (!atual) {
    throw erroBloqueioNaoEncontrado();
  }

  const dados = {
    recursoId: mudancas.recursoId === undefined ? atual.recurso_id : mudancas.recursoId,
    tipo: mudancas.tipo ?? atual.tipo,
    motivo: mudancas.motivo === undefined ? atual.motivo : mudancas.motivo,
    inicio: mudancas.inicio ?? new Date(atual.inicio),
    fim: mudancas.fim ?? new Date(atual.fim),
  };

  if (dados.fim <= dados.inicio) {
    throw erroPeriodoInvalido();
  }

  await garantirRecurso(tenantId, dados.recursoId);

  return formatarBloqueio(await atualizarBloqueio(tenantId, bloqueioId, dados));
}

/**
 * @param {string} tenantId
 * @param {string} bloqueioId
 * @returns {Promise<{ removido: true }>}
 */
export async function excluirBloqueio(tenantId, bloqueioId) {
  if (!(await removerBloqueioRepository(tenantId, bloqueioId))) {
    throw erroBloqueioNaoEncontrado();
  }

  return { removido: true };
}
