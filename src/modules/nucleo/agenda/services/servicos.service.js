/**
 * @file SERVICE: serviços da agenda (duração, intervalo depois do atendimento e quem atende). A
 * flag `agenda.base` e o papel são conferidos no controller. Aqui ficam o nome único, a conferência
 * dos recursos vinculados e o formato da resposta.
 */
import { buscarRecursosPorIds } from '../adapters/agenda-recursos.repository.js';
import {
  atualizarServico,
  buscarServico,
  buscarServicoPorNome,
  criarServico as criarServicoRepository,
  listarRecursosDosServicos,
  listarServicos as listarServicosRepository,
  removerServico as removerServicoRepository,
  substituirRecursosDoServico,
} from '../adapters/agenda-servicos.repository.js';
import { LIMITES_DA_ESCOLHA } from '../constants/escolha.js';
import {
  erroNomeDeServicoEmUso,
  erroRecursosInvalidos,
  erroServicoNaoEncontrado,
} from './erros.js';
import { deslocamentoDaPagina, montarPagina } from './paginacao.js';

/**
 * @typedef {object} ServicoDaAgenda
 * @property {string} id
 * @property {string} nome
 * @property {string | null} descricao
 * @property {string | null} instrucoesDePreparo  vai na confirmação e no lembrete
 * @property {number} duracaoMinutos
 * @property {number} intervaloMinutos  folga depois do atendimento (limpeza, descanso)
 * @property {boolean} ativo
 * @property {string[]} recursoIds  quem atende este serviço
 * @property {string} criadoEm
 * @property {string} atualizadoEm
 */

/**
 * @param {import('../adapters/agenda-servicos.repository.js').ServicoRow} linha
 * @param {string[]} [recursoIds]
 * @returns {ServicoDaAgenda}
 */
export function formatarServico(linha, recursoIds = []) {
  return {
    id: linha.id,
    nome: linha.nome,
    descricao: linha.descricao,
    instrucoesDePreparo: linha.instrucoes_preparo,
    duracaoMinutos: linha.duracao_minutos,
    intervaloMinutos: linha.intervalo_minutos,
    ativo: linha.ativo,
    recursoIds,
    criadoEm: new Date(linha.created_at).toISOString(),
    atualizadoEm: new Date(linha.updated_at).toISOString(),
  };
}

async function garantirNomeLivre(tenantId, nome, exceto = null) {
  if (await buscarServicoPorNome(tenantId, nome, exceto)) {
    throw erroNomeDeServicoEmUso();
  }
}

/** Agrupa os vínculos lidos por serviço. */
async function recursosPorServico(tenantId, servicoIds) {
  const porServico = new Map();

  if (servicoIds.length === 0) {
    return porServico;
  }

  for (const { servico_id: servicoId, recurso_id: recursoId } of await listarRecursosDosServicos(
    tenantId,
    servicoIds,
  )) {
    porServico.set(servicoId, [...(porServico.get(servicoId) ?? []), recursoId]);
  }

  return porServico;
}

/**
 * Uma página de serviços por nome, cada um com os recursos que o atendem.
 *
 * @param {string} tenantId
 * @param {{ ativo?: boolean, busca?: string, recursoId?: string, pagina: number,
 *   porPagina: number }} filtro
 */
export async function listarServicos(tenantId, { pagina, porPagina, ...filtro }) {
  const linhas = await listarServicosRepository(tenantId, {
    ...filtro,
    limite: porPagina,
    deslocamento: deslocamentoDaPagina({ pagina, porPagina }),
  });
  const vinculos = await recursosPorServico(
    tenantId,
    linhas.map((linha) => linha.id),
  );

  return montarPagina(linhas, { pagina, porPagina }, (linha) =>
    formatarServico(linha, vinculos.get(linha.id)),
  );
}

/**
 * C14 `listarServicosParaRotina` (S3-E01): os serviços ativos do tenant, por nome, só id e nome,
 * para o dono escolher no fluxo da rotina. Quem chama confere o módulo.
 *
 * @param {string} tenantId
 * @returns {Promise<{ id: string, nome: string }[]>}
 */
export async function listarServicosParaRotina(tenantId) {
  const linhas = await listarServicosRepository(tenantId, {
    ativo: true,
    limite: LIMITES_DA_ESCOLHA.SERVICOS_LIDOS,
    deslocamento: 0,
  });

  return linhas.map(({ id, nome }) => ({ id, nome }));
}

/**
 * @param {string} tenantId
 * @param {string} servicoId
 * @returns {Promise<ServicoDaAgenda>}
 */
export async function obterServico(tenantId, servicoId) {
  const linha = await buscarServico(tenantId, servicoId);

  if (!linha) {
    throw erroServicoNaoEncontrado();
  }

  const vinculos = await recursosPorServico(tenantId, [servicoId]);

  return formatarServico(linha, vinculos.get(servicoId));
}

/**
 * @param {string} tenantId
 * @param {{ nome: string, descricao: string | null, duracaoMinutos: number,
 *   intervaloMinutos: number, ativo: boolean }} dados
 * @returns {Promise<ServicoDaAgenda>}
 */
export async function criarServico(tenantId, dados) {
  await garantirNomeLivre(tenantId, dados.nome);

  return formatarServico(await criarServicoRepository(tenantId, dados));
}

/**
 * Altera só o que veio.
 *
 * @param {string} tenantId
 * @param {string} servicoId
 * @param {{ nome?: string, descricao?: string | null, duracaoMinutos?: number,
 *   intervaloMinutos?: number, ativo?: boolean }} mudancas
 * @returns {Promise<ServicoDaAgenda>}
 */
export async function editarServico(tenantId, servicoId, mudancas) {
  const atual = await buscarServico(tenantId, servicoId);

  if (!atual) {
    throw erroServicoNaoEncontrado();
  }

  const nome = mudancas.nome ?? atual.nome;

  if (nome !== atual.nome) {
    await garantirNomeLivre(tenantId, nome, servicoId);
  }

  await atualizarServico(tenantId, servicoId, {
    nome,
    descricao: mudancas.descricao === undefined ? atual.descricao : mudancas.descricao,
    instrucoesDePreparo:
      mudancas.instrucoesDePreparo === undefined
        ? atual.instrucoes_preparo
        : mudancas.instrucoesDePreparo,
    duracaoMinutos: mudancas.duracaoMinutos ?? atual.duracao_minutos,
    intervaloMinutos: mudancas.intervaloMinutos ?? atual.intervalo_minutos,
    ativo: mudancas.ativo ?? atual.ativo,
  });

  return obterServico(tenantId, servicoId);
}

/**
 * @param {string} tenantId
 * @param {string} servicoId
 * @returns {Promise<{ removido: true }>}
 */
export async function excluirServico(tenantId, servicoId) {
  if (!(await removerServicoRepository(tenantId, servicoId))) {
    throw erroServicoNaoEncontrado();
  }

  return { removido: true };
}

/**
 * Troca a lista de recursos que atendem o serviço. Id repetido conta uma vez; recurso de outro
 * tenant ou inexistente é 400.
 *
 * @param {string} tenantId
 * @param {string} servicoId
 * @param {string[]} recursoIds
 * @returns {Promise<ServicoDaAgenda>}
 */
export async function definirRecursosDoServico(tenantId, servicoId, recursoIds) {
  if (!(await buscarServico(tenantId, servicoId))) {
    throw erroServicoNaoEncontrado();
  }

  const unicos = [...new Set(recursoIds)];

  if ((await buscarRecursosPorIds(tenantId, unicos)).length !== unicos.length) {
    throw erroRecursosInvalidos();
  }

  await substituirRecursosDoServico(tenantId, servicoId, unicos);

  return obterServico(tenantId, servicoId);
}
