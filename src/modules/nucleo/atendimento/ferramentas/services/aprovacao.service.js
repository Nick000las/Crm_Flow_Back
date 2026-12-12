/**
 * @file Sugestões de ferramenta do bot na conversa (S2-A01, C13): a lista auditada e as ações
 * aprovar (executa uma vez, como o BOT) e rejeitar. A aprovação confere tudo de novo antes de
 * executar: permissão retirada depois da sugestão recusa.
 * @layer service
 */
import { AppError, erroNaoEncontrado } from '#core/errors/app-error.js';
import { podeVerConversa } from '#modules/nucleo/atendimento/inbox/visibilidade.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  lerChamada,
  lerConversaDaFerramenta,
  listarChamadasDaConversa,
  registrarPasso,
} from '../adapters/ferramentas.repository.js';
import { obterFerramenta } from '../catalogo.js';
import {
  CODIGOS_DA_FERRAMENTA,
  LIMITES_DAS_FERRAMENTAS,
  PAPEIS_QUE_DECIDEM,
  PASSOS_DA_CHAMADA,
} from '../constants.js';
import { codigoDoErroDeFerramenta, ErroDeFerramenta, erroHttpDaFerramenta } from '../erros.js';
import { sanearParaAuditoria } from '../saneamento.js';
import { conferirLiberacao, executarChamada, validarEntrada } from './executor.service.js';
import { conferirValoresDoPedido } from './valores.service.js';

/**
 * Regras:
 * - Ler: quem vê a conversa (EQP-06; MASTER incluso). Decidir: DONO e OPERADOR (MASTER só lê:
 *   403). Conversa fora do alcance, de outro tenant ou inexistente: 404.
 * - Só a chamada `sugerida` aceita decisão; o resto, 409 `ja_decidida`. Duas pessoas ao mesmo
 *   tempo: o índice único da decisão deixa uma; a outra recebe 409 e nada executa duas vezes.
 * - Aprovar grava `aprovada` (quem e quando), confere de novo a entrada, o módulo, a flag, a
 *   liberação e o C2 e executa como o BOT do tenant. Recusa ou falha depois da aprovação ficam
 *   na auditoria e voltam no item (`situacao` e `codigo`), com 200.
 *
 * @typedef {{ tenantId: string, userId: string, role: string }} Leitor
 * @typedef {import('../adapters/ferramentas.repository.js').LinhaDaChamada} LinhaDaChamada
 */

const RESUMO_MAXIMO = 200;

/** @param {Date | string | null | undefined} data */
const iso = (data) => (data ? new Date(data).toISOString() : null);

/**
 * Frase da ferramenta para quem aprova; erro ou ausência: `null`.
 *
 * @param {LinhaDaChamada} linha
 */
function resumoDaChamada(linha) {
  const ferramenta = obterFerramenta(linha.ferramenta);

  if (typeof ferramenta?.resumoParaHumano !== 'function' || !linha.entrada) {
    return null;
  }

  try {
    const texto = ferramenta.resumoParaHumano(linha.entrada, linha.saida ?? undefined);

    return typeof texto === 'string' ? sanearParaAuditoria(texto.slice(0, RESUMO_MAXIMO)) : null;
  } catch {
    return null;
  }
}

/**
 * O item da resposta. A entrada sai saneada (documentos mascarados, textos cortados).
 *
 * @param {LinhaDaChamada} linha
 */
export function itemDaChamada(linha) {
  return {
    id: linha.id,
    conversaId: linha.conversaId,
    rodadaId: linha.rodadaId,
    ferramenta: linha.ferramenta,
    autonomia: linha.autonomia,
    modoIa: linha.modoIa,
    situacao: linha.situacao,
    codigo: linha.codigo ?? null,
    entrada: sanearParaAuditoria(linha.entrada),
    saida: linha.saida ?? null,
    resumo: resumoDaChamada(linha),
    criadaEm: iso(linha.criadaEm),
    atualizadaEm: iso(linha.atualizadaEm),
    decisao: linha.decididaPorId
      ? {
          por: { id: linha.decididaPorId, nome: linha.decididaPorNome ?? null },
          em: iso(linha.decididaEm),
        }
      : null,
  };
}

/**
 * A conversa, se o leitor a vê; senão 404.
 *
 * @param {Leitor} leitor
 * @param {string} conversaId
 */
async function conversaVisivel(leitor, conversaId) {
  const conversa = await lerConversaDaFerramenta(leitor.tenantId, conversaId);

  if (!conversa || !podeVerConversa({ usuarioId: leitor.userId, papel: leitor.role }, conversa)) {
    throw erroNaoEncontrado('Conversa não encontrada');
  }

  return conversa;
}

/**
 * GET: as chamadas de ferramenta da conversa, da mais nova para a mais antiga.
 *
 * @param {Leitor} leitor
 * @param {string} conversaId
 */
export async function listarChamadas(leitor, conversaId) {
  await conversaVisivel(leitor, conversaId);

  const linhas = await listarChamadasDaConversa(leitor.tenantId, {
    conversaId,
    limite: LIMITES_DAS_FERRAMENTAS.LISTA_POR_CONVERSA,
  });

  return { itens: linhas.map(itemDaChamada) };
}

/** @param {Leitor} leitor */
function exigirQuemDecide(leitor) {
  if (!PAPEIS_QUE_DECIDEM.includes(leitor.role)) {
    throw new AppError({
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: ERROR_CODES.FORBIDDEN,
      message: 'Você não tem permissão para decidir esta sugestão',
    });
  }
}

/**
 * A chamada `sugerida` da conversa visível ao leitor que decide.
 *
 * @param {Leitor} leitor
 * @param {string} conversaId
 * @param {string} chamadaId
 */
async function sugestaoParaDecidir(leitor, conversaId, chamadaId) {
  exigirQuemDecide(leitor);

  const conversa = await conversaVisivel(leitor, conversaId);
  const chamada = await lerChamada(leitor.tenantId, { conversaId, chamadaId });

  if (!chamada) {
    throw erroNaoEncontrado('Sugestão não encontrada');
  }

  if (chamada.situacao !== PASSOS_DA_CHAMADA.SUGERIDA) {
    throw erroHttpDaFerramenta(CODIGOS_DA_FERRAMENTA.JA_DECIDIDA, { chamadaId });
  }

  return { conversa, chamada };
}

/**
 * Grava a decisão humana; 409 se outra pessoa decidiu antes.
 *
 * @param {Leitor} leitor
 * @param {string} chamadaId
 * @param {string} tipo
 */
async function gravarDecisao(leitor, chamadaId, tipo) {
  const gravou = await registrarPasso(leitor.tenantId, chamadaId, {
    tipo,
    usuarioId: leitor.userId,
  });

  if (!gravou) {
    throw erroHttpDaFerramenta(CODIGOS_DA_FERRAMENTA.JA_DECIDIDA, { chamadaId });
  }
}

/**
 * @param {Leitor} leitor
 * @param {string} conversaId
 * @param {string} chamadaId
 */
async function itemAtual(leitor, conversaId, chamadaId) {
  const linha = await lerChamada(leitor.tenantId, { conversaId, chamadaId });

  return itemDaChamada(/** @type {LinhaDaChamada} */ (linha));
}

/**
 * POST rejeitar: nada executa.
 *
 * @param {Leitor} leitor
 * @param {string} conversaId
 * @param {string} chamadaId
 */
export async function rejeitarChamada(leitor, conversaId, chamadaId) {
  await sugestaoParaDecidir(leitor, conversaId, chamadaId);
  await gravarDecisao(leitor, chamadaId, PASSOS_DA_CHAMADA.REJEITADA);

  return itemAtual(leitor, conversaId, chamadaId);
}

/**
 * POST aprovar: grava a aprovação, confere tudo de novo e executa uma vez, como o BOT.
 *
 * @param {Leitor} leitor
 * @param {string} conversaId
 * @param {string} chamadaId
 */
export async function aprovarChamada(leitor, conversaId, chamadaId) {
  const { conversa, chamada } = await sugestaoParaDecidir(leitor, conversaId, chamadaId);

  await gravarDecisao(leitor, chamadaId, PASSOS_DA_CHAMADA.APROVADA);

  const { tenantId } = leitor;
  const ferramenta = obterFerramenta(chamada.ferramenta);

  try {
    if (!ferramenta) {
      throw new ErroDeFerramenta(CODIGOS_DA_FERRAMENTA.DESCONHECIDA);
    }

    // Anonimizada (C4) ou fora do schema atual: a entrada não volta a valer.
    const entrada = validarEntrada(ferramenta, chamada.entrada);
    const { ator } = await conferirLiberacao(tenantId, ferramenta);

    // Teto de desconto e valores (S2-A10) de novo: o teto pode ter baixado depois da sugestão.
    await conferirValoresDoPedido(tenantId, ferramenta, entrada);

    await executarChamada({
      tenantId,
      chamadaId,
      conversa,
      ferramenta,
      entrada,
      ator,
      aprovadaPor: leitor.userId,
    });
  } catch (erro) {
    await registrarPasso(tenantId, chamadaId, {
      tipo: PASSOS_DA_CHAMADA.RECUSADA,
      codigo: codigoDoErroDeFerramenta(erro),
    });
  }

  return itemAtual(leitor, conversaId, chamadaId);
}
