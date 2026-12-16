/**
 * @file Avaliação 👍/👎 de uma resposta do bot (S2-A17): o dono marca a resposta do Simulador ou
 * de um resultado dos casos como boa ou ruim, com um comentário curto opcional. Guarda só o
 * trecho da resposta (até 500 caracteres) e o comentário saneado (até 200). Texto do cliente e
 * da resposta é DADO: nunca vira instrução.
 * @layer service
 */
import { erroNaoEncontrado } from '#core/errors/app-error.js';

import {
  comTransacaoDosTestes,
  contarAvaliacoes,
  inserirAvaliacao,
  lerDosTestes,
  mensagemDoBotNoTenant,
  selecionarAvaliacoes,
  selecionarExecucoes,
} from '../adapters/testes.repository.js';
import { sanearComentario } from '../avaliacao.js';
import { LIMITES_DOS_TESTES as L, ORIGENS_DA_AVALIACAO } from '../constants.js';

const POR_CENTO = 100;

/**
 * Registra a avaliação. Na origem `caso`, a execução precisa existir no tenant (404 se não).
 *
 * @param {string} tenantId
 * @param {{ usuarioId: string }} ator
 * @param {{
 *   origem: string, avaliacao: string, comentario: string | null, trechoDaResposta: string,
 *   casoReferencia: string | null, execucaoId: string | null, mensagemId?: string | null,
 * }} dados
 */
export function registrarAvaliacao(tenantId, { usuarioId }, dados) {
  return comTransacaoDosTestes(tenantId, async (tx) => {
    if (dados.origem === ORIGENS_DA_AVALIACAO.CASO) {
      const [execucao] = await selecionarExecucoes(tx, tenantId, dados.execucaoId, 1);

      if (!execucao) {
        throw erroNaoEncontrado('Execução não encontrada para avaliar esta resposta.');
      }
    }

    if (dados.mensagemId) {
      const existe = await mensagemDoBotNoTenant(tx, tenantId, dados.mensagemId);

      if (!existe) {
        throw erroNaoEncontrado('Resposta não encontrada para avaliar.');
      }
    }

    const comentario = sanearComentario(dados.comentario);
    const linha = await inserirAvaliacao(tx, tenantId, {
      ...dados,
      mensagemId: dados.mensagemId ?? null,
      comentario,
      usuarioId,
    });

    return {
      id: linha.id,
      origem: dados.origem,
      avaliacao: dados.avaliacao,
      comentario,
      criadaEm: linha.criadaEm,
    };
  });
}

/**
 * O resumo de aprovação (boas, ruins e a taxa) e as avaliações mais recentes.
 *
 * @param {string} tenantId
 */
export async function listarAvaliacoes(tenantId) {
  return lerDosTestes(tenantId, async (tx) => {
    const { boas, ruins } = await contarAvaliacoes(tx, tenantId);
    const total = boas + ruins;
    const ultimas = await selecionarAvaliacoes(tx, tenantId, L.HISTORICO);

    return {
      resumo: {
        total,
        boas,
        ruins,
        taxaDeAprovacao: total === 0 ? null : Math.round((boas / total) * POR_CENTO),
      },
      ultimas,
    };
  });
}
