/**
 * @file Notas internas da conversa e menção a colega (S2-G03, INB-06 e INB-07). A nota fica só
 * para a equipe: tabela própria, nunca vira mensagem nem entra no contexto do bot. Quem vê a
 * conversa (EQP-06) lê e escreve (o MASTER só lê). A menção notifica o colega pelo sino, e só
 * quem é do mesmo tenant, está ativo e vê a conversa pode ser mencionado.
 * @layer service
 */
import {
  AppError,
  erroDeConflito,
  erroDeValidacao,
  erroNaoEncontrado,
} from '#core/errors/app-error.js';
import { criarNotificacoes } from '#core/notificacoes/notificacoes.js';
import { MODULO_ATENDIMENTO } from '#modules/nucleo/atendimento/constants.js';
import { listarDestinosPossiveis } from '#modules/nucleo/atendimento/inbox/adapters/atribuicao.repository.js';
import { buscarResponsavelDaConversa } from '#modules/nucleo/atendimento/inbox/adapters/tempo-real.repository.js';
import { PAPEIS_QUE_RECEBEM_CONVERSA } from '#modules/nucleo/atendimento/inbox/atribuicao.constants.js';
import { TIPOS_DE_AVISO } from '#modules/nucleo/atendimento/inbox/constants.js';
import { podeVerConversa } from '#modules/nucleo/atendimento/inbox/visibilidade.js';
import { avisarSemFalhar } from '#modules/nucleo/atendimento/services/avisar-conversa.service.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  buscarColegasAtivos,
  buscarNota,
  editarTextoDaNota,
  gravarNota,
  listarNotas,
  listarVersoes,
} from '../adapters/notas-internas.repository.js';
import {
  LIMITES_DAS_NOTAS,
  MENSAGENS_DAS_NOTAS,
  TIPO_DE_NOTIFICACAO_DA_MENCAO,
} from '../constants.js';

/** @typedef {{ tenantId: string, userId: string, role: string }} Leitor */

const erroDeNotaQueMudou = () => erroDeConflito('editadaEm', MENSAGENS_DAS_NOTAS.NOTA_MUDOU);

const erroDeNaoAutor = () =>
  new AppError({
    statusCode: HTTP_STATUS.FORBIDDEN,
    code: ERROR_CODES.FORBIDDEN,
    message: MENSAGENS_DAS_NOTAS.SO_O_AUTOR,
  });

/**
 * A conversa existe no tenant e o leitor pode vê-la; fora disso 404 (não se revela a conversa
 * de outro).
 *
 * @param {Leitor} leitor
 * @param {string} conversaId
 */
async function conversaVisivel(leitor, conversaId) {
  const conversa = await buscarResponsavelDaConversa(leitor.tenantId, conversaId);

  if (!conversa || !podeVerConversa({ usuarioId: leitor.userId, papel: leitor.role }, conversa)) {
    throw erroNaoEncontrado(MENSAGENS_DAS_NOTAS.CONVERSA_NAO_ENCONTRADA);
  }

  return conversa;
}

/**
 * GET /atendimento/conversas/:conversaId/notas.
 *
 * @param {Leitor} leitor
 * @param {string} conversaId
 */
export async function listarNotasDaConversa(leitor, conversaId) {
  await conversaVisivel(leitor, conversaId);

  return { itens: await listarNotas(leitor.tenantId, conversaId) };
}

/**
 * GET /atendimento/conversas/:conversaId/colegas-para-mencao: quem pode ser mencionado nesta
 * conversa (ativo, do tenant, vê a conversa), menos o próprio leitor.
 *
 * @param {Leitor} leitor
 * @param {string} conversaId
 */
export async function colegasParaMencao(leitor, conversaId) {
  const conversa = await conversaVisivel(leitor, conversaId);
  const possiveis = await listarDestinosPossiveis(leitor.tenantId);

  return {
    itens: possiveis.filter(
      (colega) =>
        colega.id !== leitor.userId &&
        podeVerConversa({ usuarioId: colega.id, papel: colega.papel }, conversa),
    ),
  };
}

/**
 * Confere que cada mencionado é colega ativo do tenant e vê a conversa. Qualquer um fora disso
 * recusa a nota inteira: não se notifica quem não pode abri-la.
 *
 * @param {Leitor} leitor
 * @param {{ responsavelId: string | null }} conversa
 * @param {string[]} ids
 */
async function conferirMencoes(leitor, conversa, ids) {
  const colegas = await buscarColegasAtivos(leitor.tenantId, ids, PAPEIS_QUE_RECEBEM_CONVERSA);
  const validos = new Set(
    colegas
      .filter((colega) => podeVerConversa({ usuarioId: colega.id, papel: colega.papel }, conversa))
      .map((colega) => colega.id),
  );

  if (ids.some((id) => !validos.has(id))) {
    throw erroDeValidacao('mencoes', MENSAGENS_DAS_NOTAS.MENCAO_INVALIDA);
  }
}

/**
 * Notifica cada colega mencionado (menos o autor e quem já estava mencionado). A nota já está
 * gravada: falha do sino não a desfaz.
 *
 * @param {Leitor} leitor
 * @param {import('../adapters/notas-internas.repository.js').NotaInterna} nota
 * @param {string[]} [jaMencionados]
 */
async function notificarMencoes(leitor, nota, jaMencionados = []) {
  const destinatarios = nota.mencoes.filter(
    (id) => id !== leitor.userId && !jaMencionados.includes(id),
  );

  if (destinatarios.length === 0) {
    return;
  }

  const trecho = nota.texto.slice(0, LIMITES_DAS_NOTAS.TRECHO_DA_NOTIFICACAO);
  const titulo = MENSAGENS_DAS_NOTAS.TITULO_DA_MENCAO(
    nota.autor?.nome ?? MENSAGENS_DAS_NOTAS.AUTOR_SEM_NOME,
  );

  try {
    await criarNotificacoes(
      leitor.tenantId,
      destinatarios.map((usuarioId) => ({
        usuarioId,
        modulo: MODULO_ATENDIMENTO,
        tipo: TIPO_DE_NOTIFICACAO_DA_MENCAO,
        titulo,
        corpo: trecho,
        dados: { conversaId: nota.conversaId, notaId: nota.id },
        chaveDedup: `${TIPO_DE_NOTIFICACAO_DA_MENCAO}:${nota.id}`,
      })),
    );
  } catch {
    console.error(
      `[atendimento] menção não notificada: nota ${nota.id} (tenant ${leitor.tenantId})`,
    );
  }
}

/**
 * POST /atendimento/conversas/:conversaId/notas (DONO e OPERADOR, pela rota): grava a nota, notifica
 * os mencionados e avisa as telas que veem a conversa.
 *
 * @param {Leitor} leitor
 * @param {string} conversaId
 * @param {{ texto: string, mencoes: string[] }} entrada
 */
export async function criarNotaNaConversa(leitor, conversaId, { texto, mencoes }) {
  const conversa = await conversaVisivel(leitor, conversaId);

  await conferirMencoes(leitor, conversa, mencoes);

  const nota = await gravarNota(leitor.tenantId, {
    conversaId,
    autorId: leitor.userId,
    texto,
    mencoes,
  });

  await notificarMencoes(leitor, nota);
  await avisarSemFalhar(leitor.tenantId, conversaId, TIPOS_DE_AVISO.CONVERSA);

  return nota;
}

/** A nota da conversa que o leitor vê; fora disso 404. */
async function notaVisivel(leitor, conversaId, notaId) {
  const conversa = await conversaVisivel(leitor, conversaId);
  const nota = await buscarNota(leitor.tenantId, conversaId, notaId);

  if (!nota) {
    throw erroNaoEncontrado(MENSAGENS_DAS_NOTAS.NOTA_NAO_ENCONTRADA);
  }

  return { conversa, nota };
}

/**
 * PATCH /atendimento/conversas/:conversaId/notas/:notaId: só o autor edita (nem o dono edita a
 * nota de outro) e nada é excluído. 409 se a nota mudou desde a leitura. Só quem passou a ser
 * mencionado é notificado.
 *
 * @param {Leitor} leitor
 * @param {{ conversaId: string, notaId: string, texto: string, mencoes: string[],
 *   editadaEm: string | null }} entrada
 */
export async function editarNotaDaConversa(leitor, entrada) {
  const { conversaId, notaId, texto, mencoes, editadaEm } = entrada;
  const { conversa, nota } = await notaVisivel(leitor, conversaId, notaId);

  if (nota.autor?.id !== leitor.userId) {
    throw erroDeNaoAutor();
  }

  if (nota.editadaEm !== (editadaEm ? new Date(editadaEm).toISOString() : null)) {
    throw erroDeNotaQueMudou();
  }

  const mesmasMencoes =
    mencoes.length === nota.mencoes.length && mencoes.every((id) => nota.mencoes.includes(id));

  if (texto === nota.texto && mesmasMencoes) {
    return nota;
  }

  // Quem já estava mencionado não é conferido de novo: sair da equipe não trava a edição.
  await conferirMencoes(
    leitor,
    conversa,
    mencoes.filter((id) => !nota.mencoes.includes(id)),
  );

  const gravada = await editarTextoDaNota(leitor.tenantId, {
    notaId,
    autorId: leitor.userId,
    editadaEm,
    texto,
    mencoes,
  });

  if (!gravada) {
    throw erroDeNotaQueMudou();
  }

  const atualizada = await buscarNota(leitor.tenantId, conversaId, notaId);

  await notificarMencoes(leitor, atualizada, nota.mencoes);
  await avisarSemFalhar(leitor.tenantId, conversaId, TIPOS_DE_AVISO.CONVERSA);

  return atualizada;
}

/**
 * GET /atendimento/conversas/:conversaId/notas/:notaId/versoes: quem vê a conversa vê o histórico.
 *
 * @param {Leitor} leitor
 * @param {string} conversaId
 * @param {string} notaId
 */
export async function listarVersoesDaNota(leitor, conversaId, notaId) {
  await notaVisivel(leitor, conversaId, notaId);

  return { itens: await listarVersoes(leitor.tenantId, notaId) };
}
