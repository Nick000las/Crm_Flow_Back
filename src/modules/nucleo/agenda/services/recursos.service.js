/**
 * @file SERVICE: recursos da agenda (profissional, sala e unidade). A flag `agenda.base` e o
 * papel são conferidos no controller. Aqui ficam o nome único por tipo, as regras de unidade e
 * usuário e o formato da resposta.
 */
import {
  atualizarRecurso,
  buscarRecurso,
  buscarRecursoPorNome,
  criarRecurso as criarRecursoRepository,
  listarRecursos as listarRecursosRepository,
  removerRecurso as removerRecursoRepository,
  usuarioExiste,
} from '../adapters/agenda-recursos.repository.js';
import { recursoTemReservas } from '../adapters/agenda-reservas.repository.js';
import { TIPOS_RECURSO } from '../constants.js';
import {
  erroEnderecoSoParaUnidade,
  erroNomeDeRecursoEmUso,
  erroRecursoComReservas,
  erroRecursoNaoEncontrado,
  erroUnidadeInvalida,
  erroUnidadeNaoPodeTerUnidade,
  erroUsuarioInvalido,
  erroUsuarioSoParaProfissional,
} from './erros.js';
import { deslocamentoDaPagina, montarPagina } from './paginacao.js';

/**
 * @typedef {object} RecursoDaAgenda
 * @property {string} id
 * @property {'profissional' | 'sala' | 'unidade'} tipo
 * @property {string} nome
 * @property {string | null} descricao
 * @property {string | null} usuarioId  usuário do sistema que é este profissional
 * @property {string | null} unidadeId  a unidade a que pertence (profissional ou sala)
 * @property {string | null} endereco  só na unidade
 * @property {string | null} linkDoMapa  só na unidade, sempre https
 * @property {boolean} ativo
 * @property {string} criadoEm
 * @property {string} atualizadoEm
 */

/**
 * @param {import('../adapters/agenda-recursos.repository.js').RecursoRow} linha
 * @returns {RecursoDaAgenda}
 */
export function formatarRecurso(linha) {
  return {
    id: linha.id,
    tipo: linha.tipo,
    nome: linha.nome,
    descricao: linha.descricao,
    usuarioId: linha.usuario_id,
    unidadeId: linha.unidade_id,
    endereco: linha.endereco,
    linkDoMapa: linha.link_do_mapa,
    ativo: linha.ativo,
    criadoEm: new Date(linha.created_at).toISOString(),
    atualizadoEm: new Date(linha.updated_at).toISOString(),
  };
}

/** Garante que a unidade e o usuário informados são válidos para o tipo do recurso. */
async function validarVinculos(tenantId, { tipo, usuarioId, unidadeId, endereco, linkDoMapa }) {
  if ((endereco || linkDoMapa) && tipo !== TIPOS_RECURSO.UNIDADE) {
    throw erroEnderecoSoParaUnidade();
  }

  if (usuarioId) {
    if (tipo !== TIPOS_RECURSO.PROFISSIONAL) {
      throw erroUsuarioSoParaProfissional();
    }

    if (!(await usuarioExiste(tenantId, usuarioId))) {
      throw erroUsuarioInvalido();
    }
  }

  if (unidadeId) {
    if (tipo === TIPOS_RECURSO.UNIDADE) {
      throw erroUnidadeNaoPodeTerUnidade();
    }

    const unidade = await buscarRecurso(tenantId, unidadeId);

    if (unidade?.tipo !== TIPOS_RECURSO.UNIDADE) {
      throw erroUnidadeInvalida();
    }
  }
}

async function garantirNomeLivre(tenantId, tipo, nome, exceto = null) {
  if (await buscarRecursoPorNome(tenantId, tipo, nome, exceto)) {
    throw erroNomeDeRecursoEmUso();
  }
}

/**
 * Uma página de recursos, por tipo e nome.
 *
 * @param {string} tenantId
 * @param {{ tipo?: string, ativo?: boolean, busca?: string, pagina: number,
 *   porPagina: number }} filtro
 */
export async function listarRecursos(tenantId, { pagina, porPagina, ...filtro }) {
  const linhas = await listarRecursosRepository(tenantId, {
    ...filtro,
    limite: porPagina,
    deslocamento: deslocamentoDaPagina({ pagina, porPagina }),
  });

  return montarPagina(linhas, { pagina, porPagina }, formatarRecurso);
}

/**
 * @param {string} tenantId
 * @param {string} recursoId
 * @returns {Promise<RecursoDaAgenda>}
 */
export async function obterRecurso(tenantId, recursoId) {
  const linha = await buscarRecurso(tenantId, recursoId);

  if (!linha) {
    throw erroRecursoNaoEncontrado();
  }

  return formatarRecurso(linha);
}

/**
 * @param {string} tenantId
 * @param {{ tipo: string, nome: string, descricao: string | null, usuarioId: string | null,
 *   unidadeId: string | null, endereco?: string | null, linkDoMapa?: string | null,
 *   ativo: boolean }} dados
 * @returns {Promise<RecursoDaAgenda>}
 */
export async function criarRecurso(tenantId, dados) {
  await validarVinculos(tenantId, dados);
  await garantirNomeLivre(tenantId, dados.tipo, dados.nome);

  return formatarRecurso(await criarRecursoRepository(tenantId, dados));
}

/**
 * Altera só o que veio. O tipo não muda.
 *
 * @param {string} tenantId
 * @param {string} recursoId
 * @param {{ nome?: string, descricao?: string | null, usuarioId?: string | null,
 *   unidadeId?: string | null, endereco?: string | null, linkDoMapa?: string | null,
 *   ativo?: boolean }} mudancas
 * @returns {Promise<RecursoDaAgenda>}
 */
export async function editarRecurso(tenantId, recursoId, mudancas) {
  const atual = await buscarRecurso(tenantId, recursoId);

  if (!atual) {
    throw erroRecursoNaoEncontrado();
  }

  const dados = {
    nome: mudancas.nome ?? atual.nome,
    descricao: mudancas.descricao === undefined ? atual.descricao : mudancas.descricao,
    usuarioId: mudancas.usuarioId === undefined ? atual.usuario_id : mudancas.usuarioId,
    unidadeId: mudancas.unidadeId === undefined ? atual.unidade_id : mudancas.unidadeId,
    endereco: mudancas.endereco === undefined ? atual.endereco : mudancas.endereco,
    linkDoMapa: mudancas.linkDoMapa === undefined ? atual.link_do_mapa : mudancas.linkDoMapa,
    ativo: mudancas.ativo ?? atual.ativo,
  };

  if (dados.unidadeId === recursoId) {
    throw erroUnidadeInvalida();
  }

  await validarVinculos(tenantId, { tipo: atual.tipo, ...dados });

  if (dados.nome !== atual.nome) {
    await garantirNomeLivre(tenantId, atual.tipo, dados.nome, recursoId);
  }

  const linha = await atualizarRecurso(tenantId, recursoId, dados);

  return formatarRecurso(linha ?? (await buscarRecurso(tenantId, recursoId)));
}

/**
 * @param {string} tenantId
 * @param {string} recursoId
 * @returns {Promise<{ removido: true }>}
 */
export async function excluirRecurso(tenantId, recursoId) {
  // S2-B02: a reserva é histórico; o recurso com reserva se desativa (a FK também recusa).
  if (await recursoTemReservas(tenantId, recursoId)) {
    throw erroRecursoComReservas();
  }

  if (!(await removerRecursoRepository(tenantId, recursoId))) {
    throw erroRecursoNaoEncontrado();
  }

  return { removido: true };
}
