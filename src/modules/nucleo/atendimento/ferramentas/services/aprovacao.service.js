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
  contarSugestoesPorAcao,
  lerChamada,
  lerConversaDaFerramenta,
  listarChamadasDaConversa,
  registrarPasso,
} from '../adapters/ferramentas.repository.js';
import { listarFerramentas, obterFerramenta } from '../catalogo.js';
import {
  CODIGOS_DA_FERRAMENTA,
  JANELA_DA_TAXA_DIAS,
  LIMITES_DA_REJEICAO,
  LIMITES_DAS_FERRAMENTAS,
  MOTIVOS_DA_REJEICAO,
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
 * @param {Record<string, unknown>} [contextos]  por ferramenta, o que `contextoDoResumo` devolveu
 */
function resumoDaChamada(linha, contextos = {}) {
  const ferramenta = obterFerramenta(linha.ferramenta);

  if (typeof ferramenta?.resumoParaHumano !== 'function' || !linha.entrada) {
    return null;
  }

  try {
    const texto = ferramenta.resumoParaHumano(
      linha.entrada,
      linha.saida ?? undefined,
      contextos[linha.ferramenta],
    );

    return typeof texto === 'string' ? sanearParaAuditoria(texto.slice(0, RESUMO_MAXIMO)) : null;
  } catch {
    return null;
  }
}

/**
 * O item da resposta. A entrada sai saneada (documentos mascarados, textos cortados).
 *
 * @param {LinhaDaChamada} linha
 * @param {Record<string, unknown>} [contextos]
 */
export function itemDaChamada(linha, contextos = {}) {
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
    resumo: resumoDaChamada(linha, contextos),
    criadaEm: iso(linha.criadaEm),
    atualizadaEm: iso(linha.atualizadaEm),
    decisao: linha.decididaPorId
      ? {
          por: { id: linha.decididaPorId, nome: linha.decididaPorNome ?? null },
          em: iso(linha.decididaEm),
          // S2-A15: só a rejeição tem motivo; o texto livre é dado (saneado na gravação).
          motivo: linha.motivo ?? null,
          motivoTexto: linha.motivoTexto ?? null,
        }
      : null,
  };
}

/**
 * O contexto do resumo de cada ferramenta que o pede (`contextoDoResumo`), buscado uma vez para
 * as chamadas listadas. Erro na busca: sem contexto (o resumo cai no texto genérico).
 *
 * @param {string} tenantId
 * @param {LinhaDaChamada[]} linhas
 * @returns {Promise<Record<string, unknown>>}
 */
async function contextosDosResumos(tenantId, linhas) {
  /** @type {Record<string, unknown>} */
  const contextos = {};
  const nomes = [...new Set(linhas.map((linha) => linha.ferramenta))];

  await Promise.all(
    nomes.map(async (nome) => {
      const ferramenta = obterFerramenta(nome);

      if (typeof ferramenta?.contextoDoResumo !== 'function') {
        return;
      }

      try {
        contextos[nome] = await ferramenta.contextoDoResumo(
          tenantId,
          linhas.filter((linha) => linha.ferramenta === nome).map((linha) => linha.entrada),
        );
      } catch {
        // Sem o contexto, o resumo é genérico: a lista nunca falha por causa dele.
      }
    }),
  );

  return contextos;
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

  const contextos = await contextosDosResumos(leitor.tenantId, linhas);

  return { itens: linhas.map((linha) => itemDaChamada(linha, contextos)) };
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
 * @param {{ motivo?: string | null, motivoTexto?: string | null }} [motivo]
 */
async function gravarDecisao(leitor, chamadaId, tipo, motivo = {}) {
  const gravou = await registrarPasso(leitor.tenantId, chamadaId, {
    tipo,
    usuarioId: leitor.userId,
    ...motivo,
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

  const contextos = await contextosDosResumos(leitor.tenantId, [
    /** @type {LinhaDaChamada} */ (linha),
  ]);

  return itemDaChamada(/** @type {LinhaDaChamada} */ (linha), contextos);
}

/**
 * O texto livre do motivo como dado: saneado (documentos mascarados), sem controles, aparado e
 * cortado; vazio vira `null`. Sem motivo da lista não há texto (o CHECK da 0138 também recusa).
 *
 * @param {{ motivo?: string, texto?: string } | undefined} corpo
 */
function motivoDaRejeicao(corpo) {
  const motivo = corpo?.motivo;

  if (!motivo || !Object.values(MOTIVOS_DA_REJEICAO).includes(motivo)) {
    return { motivo: null, motivoTexto: null };
  }

  const texto = String(sanearParaAuditoria(String(corpo?.texto ?? '')))
    // eslint-disable-next-line no-control-regex -- quebras e controles não entram no dado
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .trim()
    .slice(0, LIMITES_DA_REJEICAO.TEXTO);

  return { motivo, motivoTexto: texto || null };
}

/**
 * POST rejeitar: nada executa. O motivo (S2-A15) vai na linha `rejeitada` da auditoria.
 *
 * @param {Leitor} leitor
 * @param {string} conversaId
 * @param {string} chamadaId
 * @param {{ motivo?: string, texto?: string }} [corpo]
 */
export async function rejeitarChamada(leitor, conversaId, chamadaId, corpo) {
  await sugestaoParaDecidir(leitor, conversaId, chamadaId);
  await gravarDecisao(leitor, chamadaId, PASSOS_DA_CHAMADA.REJEITADA, motivoDaRejeicao(corpo));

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

const MS_POR_DIA = 86_400_000;

/**
 * GET métricas (S2-A15): por ação do catálogo, a taxa de aprovação sem edição na janela
 * (aprovadas sem edição / sugeridas). Aprovar executa a sugestão como veio (a tela não edita),
 * então hoje toda aprovada é "sem edição". Ação sem sugestão devolve zeros e taxa `null` (nada a
 * decidir ainda). Só o tenant do leitor.
 *
 * @param {string} tenantId
 * @param {{ dias?: number, agora?: Date }} [janela]
 */
export async function metricasDeAprovacaoPorAcao(tenantId, { dias, agora = new Date() } = {}) {
  const janelaDias = dias ?? JANELA_DA_TAXA_DIAS.PADRAO;
  const desde = new Date(agora.getTime() - janelaDias * MS_POR_DIA);
  const linhas = await contarSugestoesPorAcao(tenantId, { desde });
  const porNome = new Map(linhas.map((linha) => [linha.ferramenta, linha]));
  const nomes = new Set([...listarFerramentas().map((item) => item.nome), ...porNome.keys()]);

  const itens = [...nomes].sort().map((ferramenta) => {
    const linha = porNome.get(ferramenta);
    const sugeridas = linha?.sugeridas ?? 0;
    const aprovadasSemEdicao = linha?.aprovadas ?? 0;
    const rejeitadas = linha?.rejeitadas ?? 0;

    return {
      ferramenta,
      sugeridas,
      aprovadasSemEdicao,
      rejeitadas,
      semDecisao: Math.max(sugeridas - aprovadasSemEdicao - rejeitadas, 0),
      taxaAprovacaoSemEdicao: sugeridas > 0 ? aprovadasSemEdicao / sugeridas : null,
      motivosDaRejeicao: linha?.motivos ?? {},
    };
  });

  return { janelaDias, desde: desde.toISOString(), itens };
}
