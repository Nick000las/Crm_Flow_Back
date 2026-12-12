/**
 * @file Liberação das ferramentas do bot por tenant (S2-A01, C13): o catálogo com a autonomia
 * que o dono escolheu ("Nunca faz", "Pede minha aprovação", "Faz sozinho") e a troca dela.
 * Sem escolha, a ferramenta fica desligada (default-deny, como as ações do BOT no C2).
 * @layer service
 */
import { erroDeValidacao, erroNaoEncontrado } from '#core/errors/app-error.js';

import {
  gravarAutonomiaDoTenant,
  lerAutonomiasDoTenant,
} from '../adapters/ferramentas.repository.js';
import { listarFerramentas, obterFerramenta } from '../catalogo.js';
import { AUTONOMIAS, ORDEM_DAS_AUTONOMIAS } from '../constants.js';
import { menorAutonomia } from '../definicao.js';

/**
 * GET: as ferramentas registradas com a autonomia do tenant (já limitada pelo teto).
 *
 * @param {string} tenantId
 */
export async function listarConfiguracaoDeFerramentas(tenantId) {
  const autonomias = await lerAutonomiasDoTenant(tenantId);

  return {
    itens: listarFerramentas().map((ferramenta) => ({
      nome: ferramenta.nome,
      descricao: ferramenta.descricao,
      modulo: ferramenta.modulo,
      feature: ferramenta.feature,
      acaoC2: ferramenta.acaoC2,
      reversivel: ferramenta.reversivel,
      autonomiaPadrao: ferramenta.autonomiaPadrao,
      autonomiaMaxima: ferramenta.autonomiaMaxima,
      autonomia: menorAutonomia(
        autonomias.get(ferramenta.nome) ?? AUTONOMIAS.DESLIGADO,
        ferramenta.autonomiaMaxima,
      ),
    })),
  };
}

/**
 * PUT: troca a autonomia de uma ferramenta. Acima do teto dela: 400.
 *
 * @param {string} tenantId
 * @param {string} nome
 * @param {{ autonomia: string, usuarioId: string }} escolha
 */
export async function definirAutonomiaDaFerramenta(tenantId, nome, { autonomia, usuarioId }) {
  const ferramenta = obterFerramenta(nome);

  if (!ferramenta) {
    throw erroNaoEncontrado('Ferramenta não encontrada');
  }

  const acimaDoTeto =
    ORDEM_DAS_AUTONOMIAS.indexOf(autonomia) >
    ORDEM_DAS_AUTONOMIAS.indexOf(ferramenta.autonomiaMaxima);

  if (acimaDoTeto) {
    throw erroDeValidacao(
      'autonomia',
      'Esta ferramenta sempre pede aprovação. Escolha "Pede minha aprovação" ou "Nunca faz"',
    );
  }

  await gravarAutonomiaDoTenant(tenantId, { ferramenta: nome, autonomia, usuarioId });

  return listarConfiguracaoDeFerramentas(tenantId);
}
