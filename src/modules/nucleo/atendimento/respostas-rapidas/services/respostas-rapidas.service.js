/**
 * @file Respostas rápidas do inbox (S2-G03, INB-05): o dono cadastra o atalho e o texto; a equipe
 * lista e usa pelo "/" do compositor. O texto só sai ao cliente depois que a pessoa revisa e
 * envia (a tela troca as variáveis e deixa editar).
 * @layer service
 */
import { erroDeConflito, erroDeValidacao, erroNaoEncontrado } from '#core/errors/app-error.js';

import {
  apagarResposta,
  atualizarResposta,
  criarResposta,
  listarRespostas,
} from '../adapters/respostas-rapidas.repository.js';
import {
  LIMITES_DAS_RESPOSTAS_RAPIDAS,
  MENSAGENS_DAS_RESPOSTAS_RAPIDAS as MENSAGENS,
} from '../constants.js';

/** @typedef {{ tenantId: string, userId: string, role: string }} Leitor */

/**
 * GET /atendimento/respostas-rapidas: o catálogo do tenant por atalho. O compositor pede só as
 * ativas; a gestão pede também as desativadas.
 *
 * @param {Leitor} leitor
 * @param {{ incluirDesativadas: boolean }} filtro
 */
export async function listarRespostasRapidas(leitor, { incluirDesativadas }) {
  return {
    itens: await listarRespostas(leitor.tenantId, { incluirDesativadas }),
    limite: LIMITES_DAS_RESPOSTAS_RAPIDAS.POR_TENANT,
  };
}

/**
 * POST (só o DONO, pela rota): atalho repetido e catálogo cheio são recusados com mensagem.
 *
 * @param {Leitor} leitor
 * @param {{ atalho: string, titulo: string, texto: string }} dados
 */
export async function criarRespostaRapida(leitor, dados) {
  const resultado = await criarResposta(leitor.tenantId, {
    ...dados,
    autorId: leitor.userId,
    limite: LIMITES_DAS_RESPOSTAS_RAPIDAS.POR_TENANT,
  });

  if ('recusa' in resultado) {
    throw resultado.recusa === 'repetido'
      ? erroDeConflito('atalho', MENSAGENS.ATALHO_REPETIDO)
      : erroDeValidacao('atalho', MENSAGENS.LIMITE_DO_CATALOGO);
  }

  return resultado.resposta;
}

/**
 * PATCH (só o DONO, pela rota): atalho, título, texto ou ativar e desativar.
 *
 * @param {Leitor} leitor
 * @param {string} respostaId
 * @param {{ atalho?: string, titulo?: string, texto?: string, ativa?: boolean }} mudanca
 */
export async function editarRespostaRapida(leitor, respostaId, mudanca) {
  const resultado = await atualizarResposta(leitor.tenantId, respostaId, mudanca);

  if ('recusa' in resultado) {
    throw resultado.recusa === 'repetido'
      ? erroDeConflito('atalho', MENSAGENS.ATALHO_REPETIDO)
      : erroNaoEncontrado(MENSAGENS.NAO_ENCONTRADA);
  }

  return resultado.resposta;
}

/**
 * DELETE (só o DONO, pela rota).
 *
 * @param {Leitor} leitor
 * @param {string} respostaId
 */
export async function apagarRespostaRapida(leitor, respostaId) {
  if (!(await apagarResposta(leitor.tenantId, respostaId))) {
    throw erroNaoEncontrado(MENSAGENS.NAO_ENCONTRADA);
  }

  return { id: respostaId, apagada: true };
}
