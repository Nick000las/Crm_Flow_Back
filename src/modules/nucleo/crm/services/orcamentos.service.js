/**
 * @file SERVICE: orçamentos do negócio (S2-D02, VEN-05). Monta os itens (catálogo ou avulso),
 * calcula os totais no back, confere o teto de desconto do tenant (com a exceção só do DONO,
 * auditada), a validade, as transições de situação e a versão da edição; grava com histórico
 * append-only e evento no outbox, na mesma transação. A visibilidade do negócio (D4) é do hook
 * das rotas `/crm/oportunidades/:id/*` e da API pública; o papel chega do contexto.
 * @layer service
 */
import { lerConfiguracao } from '#core/configuracao-tenant/configuracao-tenant.service.js';
import { acharChaveDeConfiguracao } from '#core/configuracao-tenant/registro.js';
import { AppError, erroDeConflito, erroNaoEncontrado } from '#core/errors/app-error.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';
import { percentualParaCentesimos } from '#shared/dinheiro/teto-de-desconto.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  apagarOrcamento,
  atualizarOrcamento,
  buscarItensDoCatalogoPorIds,
  buscarOrcamento,
  buscarOrcamentoNaTransacao,
  comNegocioTravado,
  gravarItens,
  gravarSituacao,
  inserirHistorico,
  inserirOrcamento,
  listarHistoricoDoOrcamento,
  listarOrcamentosDoNegocio,
  proximoNumero,
} from '../adapters/crm-orcamentos.repository.js';
import { publicarEvento } from '../adapters/crm-outbox.repository.js';
import {
  ACOES_DO_HISTORICO_ORCAMENTO,
  CHAVE_DO_TETO_DE_DESCONTO,
  ENTIDADE_DO_EVENTO_DO_ORCAMENTO,
  EVENTOS_ORCAMENTO,
  LIMITES_ORCAMENTO,
  MENSAGENS_ORCAMENTO,
  MOEDA_DO_ORCAMENTO,
  MOTIVOS_ORCAMENTO,
  SITUACOES_GRAVADAS_ORCAMENTO,
  SITUACOES_ORCAMENTO,
  TRANSICOES_ORCAMENTO,
  TRANSICOES_QUE_EXIGEM_VALIDADE,
  VERSAO_DO_EVENTO_ORCAMENTO,
} from '../constants.js';
import { sanearTexto } from '../schemas/orcamentos.schema.js';
import { fusoDoTenant } from './forecast.service.js';
import { dataEHoraLocal } from './inatividade.service.js';
import { leadAnonimizadoNaoEditavel } from './lgpd.service.js';
import {
  calcularTotais,
  centesimosParaPercentual,
  conferirTeto,
  dataDaColuna,
  situacaoEfetiva,
  somarDias,
} from './orcamento-calculo.service.js';

/**
 * @typedef {import('../adapters/crm-orcamentos.repository.js').LinhaDoOrcamento} LinhaDoOrcamento
 * @typedef {import('#shared/dinheiro/teto-de-desconto.js').TetoDeDesconto} TetoDeDesconto
 * @typedef {{ usuarioId: string | null, papel: string | undefined, donoQueAprovou?: string | null }}
 *   Autor  `donoQueAprovou` (S2-D04): o DONO ativo que aprovou a sugestão do bot; só ele libera a
 *   exceção do teto quando o autor é o BOT, e é ele que fica registrado como quem a autorizou
 * @typedef {{
 *   catalogoItemId: string | null, nome?: string, quantidade: number,
 *   precoUnitarioCentavos?: number, descontoPercentual: number,
 * }} ItemDeEntrada
 * @typedef {{
 *   itens: ItemDeEntrada[], descontoGeralPercentual: number, validade: string,
 *   observacoes: string | null, excederTeto?: boolean,
 * }} ConteudoDeEntrada
 */

const SITUACOES_DO_HISTORICO = Object.freeze({
  [SITUACOES_GRAVADAS_ORCAMENTO.ENVIADO]: ACOES_DO_HISTORICO_ORCAMENTO.ENVIADO,
  [SITUACOES_GRAVADAS_ORCAMENTO.ACEITO]: ACOES_DO_HISTORICO_ORCAMENTO.ACEITO,
  [SITUACOES_GRAVADAS_ORCAMENTO.RECUSADO]: ACOES_DO_HISTORICO_ORCAMENTO.RECUSADO,
});

const EVENTOS_DA_SITUACAO = Object.freeze({
  [SITUACOES_GRAVADAS_ORCAMENTO.ENVIADO]: EVENTOS_ORCAMENTO.ENVIADO,
  [SITUACOES_GRAVADAS_ORCAMENTO.ACEITO]: EVENTOS_ORCAMENTO.ACEITO,
  [SITUACOES_GRAVADAS_ORCAMENTO.RECUSADO]: EVENTOS_ORCAMENTO.RECUSADO,
});

const naoEncontrado = () => erroNaoEncontrado(MENSAGENS_ORCAMENTO.NAO_ENCONTRADO);
const negocioNaoEncontrado = () => erroNaoEncontrado('Oportunidade não encontrada');

/**
 * 409 com `details.motivo` (o front decide pelo código).
 *
 * @param {string} motivo
 * @param {string} mensagem
 * @param {Record<string, unknown>} [extra]
 */
function conflito(motivo, mensagem, extra = {}) {
  return new AppError({
    statusCode: HTTP_STATUS.CONFLICT,
    code: ERROR_CODES.RESOURCE_CONFLICT,
    message: mensagem,
    fields: { orcamento: [mensagem] },
    details: { motivo, ...extra },
  });
}

/**
 * 400 de validação com vários campos (caminho do campo → mensagem).
 *
 * @param {Record<string, string>} campos
 * @param {{ mensagem?: string, motivo?: string }} [opcoes]
 */
function erroDosCampos(campos, { mensagem = MENSAGENS_ORCAMENTO.REVISE_OS_CAMPOS, motivo } = {}) {
  return new AppError({
    statusCode: HTTP_STATUS.BAD_REQUEST,
    code: ERROR_CODES.VALIDATION_ERROR,
    message: mensagem,
    fields: Object.fromEntries(Object.entries(campos).map(([campo, texto]) => [campo, [texto]])),
    ...(motivo ? { details: { motivo } } : {}),
  });
}

// ---------------------------------------------------------------------------
// Teto e data
// ---------------------------------------------------------------------------

/** A chave do teto existe neste processo? Sem o atendimento registrado, não: sem teto. */
function chaveDoTetoDeclarada() {
  try {
    return Boolean(acharChaveDeConfiguracao(CHAVE_DO_TETO_DE_DESCONTO));
  } catch {
    return false;
  }
}

/**
 * O teto de desconto do tenant (S2-A10). Mora na configuração por tenant do atendimento
 * (`atendimento.vendas.teto_desconto`); o CRM lê pelo id da chave, pelo core, sem importar o
 * atendimento (sem dependência circular: o atendimento é quem usa a API do CRM). Sem a chave no
 * processo (atendimento não registrado), sem teto: nenhum desconto passa.
 *
 * @param {string} tenantId
 * @returns {Promise<TetoDeDesconto>}
 */
export async function lerTetoDeDesconto(tenantId) {
  if (!chaveDoTetoDeclarada()) {
    return { percentualMaximo: null, porProduto: [] };
  }

  const valor = /** @type {Partial<TetoDeDesconto> | null} */ (
    await lerConfiguracao(tenantId, CHAVE_DO_TETO_DE_DESCONTO)
  );

  return {
    percentualMaximo: typeof valor?.percentualMaximo === 'number' ? valor.percentualMaximo : null,
    porProduto: Array.isArray(valor?.porProduto) ? valor.porProduto : [],
  };
}

/**
 * Hoje (`AAAA-MM-DD`) no fuso do tenant.
 *
 * @param {string} tenantId
 * @param {Date} [agora]
 */
export async function hojeDoTenant(tenantId, agora = new Date()) {
  return dataEHoraLocal(agora, await fusoDoTenant(tenantId)).data;
}

/**
 * @param {string} validade
 * @param {string} hoje
 */
function conferirValidade(validade, hoje) {
  if (validade < hoje) {
    throw erroDosCampos({ validade: MENSAGENS_ORCAMENTO.VALIDADE_NO_PASSADO });
  }

  if (validade > somarDias(hoje, LIMITES_ORCAMENTO.VALIDADE_MAXIMA_DIAS)) {
    throw erroDosCampos({ validade: MENSAGENS_ORCAMENTO.VALIDADE_LONGE });
  }
}

// ---------------------------------------------------------------------------
// Formato de saída
// ---------------------------------------------------------------------------

/** @param {Date | null} valor */
const emIso = (valor) => (valor ? new Date(valor).toISOString() : null);

/**
 * @param {LinhaDoOrcamento} linha
 * @param {string} hoje
 */
export function formatarOrcamento(linha, hoje) {
  const validade = dataDaColuna(linha.validade);
  const situacao = situacaoEfetiva(linha.situacao, validade, hoje);

  return {
    id: linha.id,
    oportunidadeId: linha.deal_id,
    numero: linha.numero,
    situacao,
    situacaoGravada: linha.situacao,
    expirado: situacao === SITUACOES_ORCAMENTO.EXPIRADO,
    validade,
    observacoes: linha.observacoes,
    moeda: linha.moeda,
    descontoGeralPercentual: centesimosParaPercentual(linha.desconto_geral_centesimos),
    itens: linha.itens.map((item) => ({
      id: item.id,
      posicao: item.posicao,
      catalogoItemId: item.catalogo_item_id,
      nome: item.nome,
      quantidade: item.quantidade,
      precoUnitarioCentavos: item.preco_unitario_centavos,
      descontoPercentual: centesimosParaPercentual(item.desconto_centesimos),
      brutoCentavos: item.bruto_centavos,
      descontoCentavos: item.desconto_centavos,
      totalCentavos: item.total_centavos,
    })),
    subtotalCentavos: linha.subtotal_centavos,
    descontoItensCentavos: linha.desconto_itens_centavos,
    descontoGeralCentavos: linha.desconto_geral_centavos,
    descontoCentavos: linha.desconto_itens_centavos + linha.desconto_geral_centavos,
    totalCentavos: linha.total_centavos,
    excecaoDeTeto: linha.excecao_teto_em
      ? {
          por: linha.excecao_teto_por
            ? { id: linha.excecao_teto_por, nome: linha.excecao_teto_por_nome }
            : null,
          em: emIso(linha.excecao_teto_em),
        }
      : null,
    versao: linha.versao,
    criadoPor: linha.criado_por ? { id: linha.criado_por, nome: linha.criado_por_nome } : null,
    criadoEm: emIso(linha.created_at),
    atualizadoEm: emIso(linha.updated_at),
    enviadoEm: emIso(linha.enviado_em),
    decididoEm: emIso(linha.decidido_em),
  };
}

/**
 * Retrato do orçamento para o histórico: valores e itens, sem as observações (texto livre que
 * pode ter dado pessoal; só se registra se mudou).
 *
 * @param {LinhaDoOrcamento | null | undefined} linha
 */
function retratoParaHistorico(linha) {
  if (!linha) {
    return null;
  }

  return {
    situacao: linha.situacao,
    validade: dataDaColuna(linha.validade),
    temObservacoes: Boolean(linha.observacoes),
    descontoGeralPercentual: centesimosParaPercentual(linha.desconto_geral_centesimos),
    totalCentavos: linha.total_centavos,
    excecaoDeTeto: Boolean(linha.excecao_teto_em),
    itens: linha.itens.map((item) => ({
      catalogoItemId: item.catalogo_item_id,
      nome: item.nome,
      quantidade: item.quantidade,
      precoUnitarioCentavos: item.preco_unitario_centavos,
      descontoPercentual: centesimosParaPercentual(item.desconto_centesimos),
      totalCentavos: item.total_centavos,
    })),
  };
}

// ---------------------------------------------------------------------------
// Montagem dos itens e conferência do teto
// ---------------------------------------------------------------------------

/**
 * Resolve cada item: do catálogo (precisa estar ativo no tenant; nome e preço padrão vêm dele;
 * preço menor que o do catálogo é recusado: diminuir é papel do desconto, que tem teto) ou
 * avulso (nome e preço obrigatórios). Em `copia` (nova versão), item do catálogo que saiu de
 * linha vira avulso com o mesmo nome e preço, em vez de recusar, e preço abaixo do catálogo de
 * hoje sobe para ele.
 *
 * @param {string} tenantId
 * @param {ItemDeEntrada[]} itens
 * @param {{ copia?: boolean }} [opcoes]
 */
async function montarItens(tenantId, itens, { copia = false } = {}) {
  const ids = [...new Set(itens.map((item) => item.catalogoItemId).filter(Boolean))];
  const catalogo = new Map(
    (await buscarItensDoCatalogoPorIds(tenantId, /** @type {string[]} */ (ids))).map((linha) => [
      linha.id,
      linha,
    ]),
  );
  /** @type {Record<string, string>} */
  const erros = {};
  let motivo;

  const montados = itens.map((item, indice) => {
    const caminho = `itens.${indice}`;
    const doCatalogo = item.catalogoItemId ? catalogo.get(item.catalogoItemId) : undefined;
    const disponivel = Boolean(doCatalogo?.ativo);
    const catalogoItemId = disponivel ? item.catalogoItemId : null;

    if (item.catalogoItemId && !disponivel && !copia) {
      erros[`${caminho}.catalogoItemId`] = MENSAGENS_ORCAMENTO.ITEM_INDISPONIVEL;
      motivo = MOTIVOS_ORCAMENTO.ITEM_DO_CATALOGO_INDISPONIVEL;
    }

    const precoDoCatalogo = disponivel ? (doCatalogo?.preco_centavos ?? null) : null;
    const nome = item.nome ?? (disponivel ? doCatalogo?.nome : undefined);
    const pedido = item.precoUnitarioCentavos ?? precoDoCatalogo ?? undefined;
    // Nova versão de um orçamento antigo: se o catálogo subiu o preço, vale o preço de agora.
    const preco =
      copia && pedido !== undefined && precoDoCatalogo !== null
        ? Math.max(pedido, precoDoCatalogo)
        : pedido;

    if (!nome) {
      erros[`${caminho}.nome`] = MENSAGENS_ORCAMENTO.NOME_OBRIGATORIO;
    }

    if (preco === undefined) {
      erros[`${caminho}.precoUnitarioCentavos`] = MENSAGENS_ORCAMENTO.PRECO_OBRIGATORIO;
    } else if (precoDoCatalogo !== null && preco < precoDoCatalogo) {
      erros[`${caminho}.precoUnitarioCentavos`] = MENSAGENS_ORCAMENTO.PRECO_ABAIXO_DO_CATALOGO;
      motivo ??= MOTIVOS_ORCAMENTO.PRECO_ABAIXO_DO_CATALOGO;
    }

    const descontoCentesimos = percentualParaCentesimos(item.descontoPercentual ?? 0);

    if (descontoCentesimos === null) {
      erros[`${caminho}.descontoPercentual`] = MENSAGENS_ORCAMENTO.PERCENTUAL_INVALIDO;
    }

    return {
      catalogoItemId,
      nome: /** @type {string} */ (nome),
      quantidade: item.quantidade,
      precoUnitarioCentavos: /** @type {number} */ (preco),
      descontoCentesimos: /** @type {number} */ (descontoCentesimos),
    };
  });

  if (Object.keys(erros).length > 0) {
    throw erroDosCampos(erros, { motivo });
  }

  return montados;
}

/**
 * 400 `desconto_acima_do_teto`, com os campos que estouram e o que a tela precisa para explicar.
 *
 * @param {import('./orcamento-calculo.service.js').ConferenciaDoTeto} conferencia
 * @param {{ descontoGeralCentesimos: number, podeExceder: boolean }} contexto
 */
function erroDeTeto(conferencia, { descontoGeralCentesimos, podeExceder }) {
  const tetoDaMensagem = conferencia.estouros[0]?.tetoPercentual ?? conferencia.tetoPercentual;
  const mensagem =
    tetoDaMensagem === null
      ? MENSAGENS_ORCAMENTO.SEM_TETO
      : MENSAGENS_ORCAMENTO.ACIMA_DO_TETO(tetoDaMensagem);
  /** @type {Record<string, string[]>} */
  const fields = {};

  for (const estouro of conferencia.estouros) {
    fields[`itens.${estouro.indice}.descontoPercentual`] = [mensagem];
  }

  if (descontoGeralCentesimos > 0) {
    fields.descontoGeralPercentual = [mensagem];
  }

  return new AppError({
    statusCode: HTTP_STATUS.BAD_REQUEST,
    code: ERROR_CODES.VALIDATION_ERROR,
    message: mensagem,
    fields,
    details: {
      motivo: MOTIVOS_ORCAMENTO.DESCONTO_ACIMA_DO_TETO,
      semTeto: conferencia.semTeto,
      tetoPercentual: conferencia.tetoPercentual,
      itens: conferencia.estouros,
      podeExceder,
    },
  });
}

/**
 * Confere o teto. Dentro: sem exceção. Fora: recusa, a não ser que o DONO tenha pedido a exceção
 * (`excederTeto`), que fica registrada (quem e quando) e auditada no histórico. Outro papel
 * pedindo a exceção: 403.
 *
 * @param {string} tenantId
 * @param {{ itens: { catalogoItemId: string | null, descontoCentesimos: number }[],
 *   descontoGeralCentesimos: number }} conteudo
 * @param {Autor & { excederTeto: boolean }} autor
 * @returns {Promise<{ excecao: null | { tetoPercentual: number | null,
 *   itens: import('./orcamento-calculo.service.js').EstouroDoTeto[], aprovadaPor?: string } }>}
 */
async function decidirTeto(tenantId, conteudo, { papel, excederTeto, donoQueAprovou = null }) {
  const temDesconto =
    conteudo.descontoGeralCentesimos > 0 ||
    conteudo.itens.some((item) => item.descontoCentesimos > 0);

  if (!temDesconto) {
    return { excecao: null };
  }

  const conferencia = conferirTeto(conteudo, await lerTetoDeDesconto(tenantId));

  if (conferencia.cabe) {
    return { excecao: null };
  }

  // S2-D04: o BOT só passa do teto com um DONO aprovando a sugestão (conferido pelo C3).
  const ehDono = papel === ROLES.DONO || Boolean(donoQueAprovou);

  if (!excederTeto) {
    throw erroDeTeto(conferencia, {
      descontoGeralCentesimos: conteudo.descontoGeralCentesimos,
      podeExceder: ehDono,
    });
  }

  if (!ehDono) {
    throw new AppError({
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: ERROR_CODES.FORBIDDEN,
      message: MENSAGENS_ORCAMENTO.SO_O_DONO_EXCEDE,
      details: { motivo: MOTIVOS_ORCAMENTO.DESCONTO_ACIMA_DO_TETO },
    });
  }

  return {
    excecao: {
      tetoPercentual: conferencia.tetoPercentual,
      itens: conferencia.estouros,
      ...(donoQueAprovou ? { aprovadaPor: donoQueAprovou } : {}),
    },
  };
}

/**
 * Do pedido ao que se grava: itens resolvidos, totais calculados aqui e a decisão do teto.
 *
 * @param {string} tenantId
 * @param {ConteudoDeEntrada} entrada
 * @param {Autor & { copia?: boolean }} autor
 */
async function prepararConteudo(tenantId, entrada, autor) {
  const itens = await montarItens(tenantId, entrada.itens, { copia: autor.copia });
  const descontoGeralCentesimos = percentualParaCentesimos(entrada.descontoGeralPercentual ?? 0);

  if (descontoGeralCentesimos === null) {
    throw erroDosCampos({ descontoGeralPercentual: MENSAGENS_ORCAMENTO.PERCENTUAL_INVALIDO });
  }

  const { excecao } = await decidirTeto(
    tenantId,
    { itens, descontoGeralCentesimos },
    { ...autor, excederTeto: entrada.excederTeto === true },
  );
  const totais = calcularTotais({ itens, descontoGeralCentesimos });

  return {
    excecao,
    itens: itens.map((item, indice) => ({ ...item, ...totais.itens[indice] })),
    dados: {
      validade: entrada.validade,
      // Saneado também aqui: quem chama o service sem passar pelo esquema não grava controle.
      observacoes: entrada.observacoes ? sanearTexto(entrada.observacoes) : null,
      descontoGeralCentesimos,
      subtotalCentavos: totais.subtotalCentavos,
      descontoItensCentavos: totais.descontoItensCentavos,
      descontoGeralCentavos: totais.descontoGeralCentavos,
      totalCentavos: totais.totalCentavos,
      excecaoTetoPor: excecao ? (autor.donoQueAprovou ?? autor.usuarioId) : null,
      usuarioId: autor.usuarioId,
    },
  };
}

// ---------------------------------------------------------------------------
// Gravação (dentro da trava do negócio)
// ---------------------------------------------------------------------------

/**
 * @param {{ archived_at: Date | null, deleted_at: Date | null, anonimizado_em: Date | null }} negocio
 */
function garantirNegocioEditavel(negocio) {
  if (negocio.deleted_at) {
    throw negocioNaoEncontrado();
  }

  if (negocio.archived_at) {
    throw erroDeConflito('oportunidade', MENSAGENS_ORCAMENTO.NEGOCIO_ARQUIVADO);
  }

  if (negocio.anonimizado_em) {
    throw leadAnonimizadoNaoEditavel();
  }
}

/**
 * Evento C1 no outbox, na transação da mudança. Só ids, números e códigos, em texto.
 *
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @param {string} tenantId
 * @param {{ tipo: string, linha: LinhaDoOrcamento, situacao: string, autorId: string | null }} evento
 */
function publicarEventoDoOrcamento(tx, tenantId, { tipo, linha, situacao, autorId }) {
  return publicarEvento(tx, tenantId, {
    tipo,
    entidade: ENTIDADE_DO_EVENTO_DO_ORCAMENTO,
    entidadeId: linha.id,
    payload: {
      versao: VERSAO_DO_EVENTO_ORCAMENTO,
      orcamentoId: linha.id,
      oportunidadeId: linha.deal_id,
      numero: String(linha.numero),
      situacao,
      totalCentavos: String(linha.total_centavos),
      moeda: MOEDA_DO_ORCAMENTO,
      ...(autorId ? { autorId } : {}),
    },
  });
}

/**
 * Histórico da gravação e, se houve exceção do teto, a linha própria dela.
 *
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @param {string} tenantId
 * @param {{ acao: string, antes: LinhaDoOrcamento | null, depois: LinhaDoOrcamento,
 *   excecao: unknown, usuarioId: string | null, observacoesMudaram: boolean }} registro
 */
async function registrarNoHistorico(tx, tenantId, registro) {
  const { acao, antes, depois, excecao, usuarioId, observacoesMudaram } = registro;
  const base = { dealId: depois.deal_id, orcamentoId: depois.id, numero: depois.numero, usuarioId };

  await inserirHistorico(tx, tenantId, {
    ...base,
    acao,
    antes: retratoParaHistorico(antes),
    depois: { ...retratoParaHistorico(depois), observacoesMudaram },
  });

  if (excecao) {
    await inserirHistorico(tx, tenantId, {
      ...base,
      acao: ACOES_DO_HISTORICO_ORCAMENTO.EXCECAO_TETO,
      antes: null,
      depois: excecao,
    });
  }
}

/**
 * Executa o caso de uso com o negócio travado e devolve o orçamento formatado.
 *
 * @template T
 * @param {string} tenantId
 * @param {string} dealId
 * @param {(tx: import('@prisma/client').Prisma.TransactionClient) => Promise<LinhaDoOrcamento>} casoDeUso
 */
async function gravarComNegocioTravado(tenantId, dealId, casoDeUso) {
  const hoje = await hojeDoTenant(tenantId);
  const linha = await comNegocioTravado(tenantId, dealId, async (tx, negocio) => {
    garantirNegocioEditavel(negocio);

    return casoDeUso(tx);
  });

  if (!linha) {
    throw negocioNaoEncontrado();
  }

  return formatarOrcamento(linha, hoje);
}

/**
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @param {string} tenantId
 * @param {{ dealId: string, orcamentoId: string }} alvo
 */
async function orcamentoTravado(tx, tenantId, alvo) {
  const linha = await buscarOrcamentoNaTransacao(tx, tenantId, alvo);

  if (!linha) {
    throw naoEncontrado();
  }

  return linha;
}

/**
 * @param {LinhaDoOrcamento} linha
 * @param {number} versao
 * @param {string} hoje
 */
function garantirVersao(linha, versao, hoje) {
  if (linha.versao !== versao) {
    throw conflito(
      MOTIVOS_ORCAMENTO.VERSAO_DESATUALIZADA,
      MENSAGENS_ORCAMENTO.VERSAO_DESATUALIZADA,
      {
        atual: formatarOrcamento(linha, hoje),
      },
    );
  }
}

// ---------------------------------------------------------------------------
// Casos de uso
// ---------------------------------------------------------------------------

/**
 * Os orçamentos do negócio (mais novo primeiro) e o que a tela precisa para orientar: o teto
 * (para avisar antes de salvar), se o papel pode passar do teto, hoje e a validade padrão.
 *
 * @param {string} tenantId
 * @param {string} dealId
 * @param {{ papel?: string }} acesso
 */
export async function listarOrcamentos(tenantId, dealId, { papel } = {}) {
  const [hoje, teto, linhas] = await Promise.all([
    hojeDoTenant(tenantId),
    lerTetoDeDesconto(tenantId),
    listarOrcamentosDoNegocio(tenantId, dealId),
  ]);

  return {
    itens: linhas.map((linha) => formatarOrcamento(linha, hoje)),
    teto: {
      definido: teto.percentualMaximo !== null || (teto.porProduto?.length ?? 0) > 0,
      percentualMaximo: teto.percentualMaximo,
      porProduto: teto.porProduto ?? [],
    },
    podeExcederTeto: papel === ROLES.DONO,
    hoje,
    validadePadrao: somarDias(hoje, LIMITES_ORCAMENTO.VALIDADE_PADRAO_DIAS),
    limites: {
      itens: LIMITES_ORCAMENTO.ITENS_MAXIMOS,
      quantidadeMaxima: LIMITES_ORCAMENTO.QUANTIDADE_MAXIMA,
      observacoes: LIMITES_ORCAMENTO.OBSERVACOES_MAXIMAS,
      validadeMaximaDias: LIMITES_ORCAMENTO.VALIDADE_MAXIMA_DIAS,
    },
  };
}

/**
 * @param {string} tenantId
 * @param {{ orcamentoId: string, dealId?: string }} alvo
 */
export async function obterOrcamento(tenantId, alvo) {
  const [hoje, linha] = await Promise.all([
    hojeDoTenant(tenantId),
    buscarOrcamento(tenantId, alvo),
  ]);

  if (!linha) {
    throw naoEncontrado();
  }

  return formatarOrcamento(linha, hoje);
}

/**
 * Cria um rascunho (número = o seguinte do negócio).
 *
 * @param {string} tenantId
 * @param {string} dealId
 * @param {ConteudoDeEntrada} entrada
 * @param {Autor & { copia?: boolean }} autor
 */
export async function criarOrcamento(tenantId, dealId, entrada, autor) {
  conferirValidade(entrada.validade, await hojeDoTenant(tenantId));

  const conteudo = await prepararConteudo(tenantId, entrada, autor);

  return gravarComNegocioTravado(tenantId, dealId, async (tx) => {
    const numero = await proximoNumero(tx, tenantId, dealId);
    const orcamentoId = await inserirOrcamento(tx, tenantId, {
      dealId,
      numero,
      dados: conteudo.dados,
    });

    await gravarItens(tx, tenantId, orcamentoId, conteudo.itens);

    const depois = await orcamentoTravado(tx, tenantId, { dealId, orcamentoId });

    await registrarNoHistorico(tx, tenantId, {
      acao: ACOES_DO_HISTORICO_ORCAMENTO.CRIADO,
      antes: null,
      depois,
      excecao: conteudo.excecao,
      usuarioId: autor.usuarioId,
      observacoesMudaram: Boolean(depois.observacoes),
    });

    await publicarEventoDoOrcamento(tx, tenantId, {
      tipo: EVENTOS_ORCAMENTO.SALVO,
      linha: depois,
      situacao: depois.situacao,
      autorId: autor.usuarioId,
    });

    return depois;
  });
}

/**
 * Troca o conteúdo do rascunho (inclusive o vencido: a nova validade o devolve a rascunho). Só
 * com a versão que a pessoa viu (`versao`); outra: 409 com o atual.
 *
 * @param {string} tenantId
 * @param {{ dealId: string, orcamentoId: string }} alvo
 * @param {ConteudoDeEntrada & { versao: number }} entrada
 * @param {Autor} autor
 */
export async function editarOrcamento(tenantId, alvo, entrada, autor) {
  const hoje = await hojeDoTenant(tenantId);

  conferirValidade(entrada.validade, hoje);

  const conteudo = await prepararConteudo(tenantId, entrada, autor);

  return gravarComNegocioTravado(tenantId, alvo.dealId, async (tx) => {
    const antes = await orcamentoTravado(tx, tenantId, alvo);

    garantirVersao(antes, entrada.versao, hoje);

    if (antes.situacao !== SITUACOES_GRAVADAS_ORCAMENTO.RASCUNHO) {
      throw conflito(MOTIVOS_ORCAMENTO.NAO_EDITAVEL, MENSAGENS_ORCAMENTO.NAO_EDITAVEL);
    }

    await atualizarOrcamento(tx, tenantId, antes.id, conteudo.dados);
    await gravarItens(tx, tenantId, antes.id, conteudo.itens);

    const depois = await orcamentoTravado(tx, tenantId, alvo);

    await registrarNoHistorico(tx, tenantId, {
      acao: ACOES_DO_HISTORICO_ORCAMENTO.EDITADO,
      antes,
      depois,
      excecao: conteudo.excecao,
      usuarioId: autor.usuarioId,
      observacoesMudaram: (antes.observacoes ?? null) !== (depois.observacoes ?? null),
    });

    await publicarEventoDoOrcamento(tx, tenantId, {
      tipo: EVENTOS_ORCAMENTO.SALVO,
      linha: depois,
      situacao: depois.situacao,
      autorId: autor.usuarioId,
    });

    return depois;
  });
}

/**
 * Rascunho → enviado (dentro da validade, com o teto conferido de novo: ele pode ter baixado);
 * enviado → aceito (dentro da validade) ou recusado. Aceito e recusado são finais.
 *
 * @param {string} tenantId
 * @param {{ dealId: string, orcamentoId: string }} alvo
 * @param {{ situacao: string, versao: number, excederTeto?: boolean }} pedido
 * @param {Autor} autor
 */
export async function mudarSituacaoDoOrcamento(tenantId, alvo, pedido, autor) {
  const hoje = await hojeDoTenant(tenantId);
  const enviando = pedido.situacao === SITUACOES_GRAVADAS_ORCAMENTO.ENVIADO;

  return gravarComNegocioTravado(tenantId, alvo.dealId, async (tx) => {
    const antes = await orcamentoTravado(tx, tenantId, alvo);

    garantirVersao(antes, pedido.versao, hoje);

    if (!TRANSICOES_ORCAMENTO[antes.situacao]?.includes(pedido.situacao)) {
      throw conflito(MOTIVOS_ORCAMENTO.TRANSICAO_INVALIDA, MENSAGENS_ORCAMENTO.TRANSICAO_INVALIDA, {
        de: antes.situacao,
        para: pedido.situacao,
      });
    }

    const vencido =
      situacaoEfetiva(antes.situacao, dataDaColuna(antes.validade), hoje) ===
      SITUACOES_ORCAMENTO.EXPIRADO;

    if (vencido && TRANSICOES_QUE_EXIGEM_VALIDADE.includes(/** @type {any} */ (pedido.situacao))) {
      throw conflito(MOTIVOS_ORCAMENTO.EXPIRADO, MENSAGENS_ORCAMENTO.EXPIRADO);
    }

    if (enviando && antes.itens.length === 0) {
      throw conflito(MOTIVOS_ORCAMENTO.TRANSICAO_INVALIDA, MENSAGENS_ORCAMENTO.SEM_ITENS);
    }

    // A exceção que o dono já autorizou vale no envio (quem envia pode ser o operador). Sem ela,
    // o teto é conferido de novo: ele pode ter baixado desde o rascunho.
    const { excecao: excecaoNova } =
      enviando && !antes.excecao_teto_em
        ? await decidirTeto(
            tenantId,
            {
              itens: antes.itens.map((item) => ({
                catalogoItemId: item.catalogo_item_id,
                descontoCentesimos: item.desconto_centesimos,
              })),
              descontoGeralCentesimos: antes.desconto_geral_centesimos,
            },
            { ...autor, excederTeto: pedido.excederTeto === true },
          )
        : { excecao: null };

    await gravarSituacao(tx, tenantId, antes.id, {
      situacao: pedido.situacao,
      marcarEnvio: enviando,
      usuarioId: autor.usuarioId,
      excecaoTetoPor: excecaoNova ? autor.usuarioId : null,
    });

    const depois = await orcamentoTravado(tx, tenantId, alvo);

    await registrarNoHistorico(tx, tenantId, {
      acao: SITUACOES_DO_HISTORICO[pedido.situacao],
      antes,
      depois,
      excecao: excecaoNova,
      usuarioId: autor.usuarioId,
      observacoesMudaram: false,
    });

    await publicarEventoDoOrcamento(tx, tenantId, {
      tipo: EVENTOS_DA_SITUACAO[pedido.situacao],
      linha: depois,
      situacao: depois.situacao,
      autorId: autor.usuarioId,
    });

    return depois;
  });
}

/**
 * Nova versão: rascunho com o número seguinte, copiando itens, descontos e observações. A
 * validade é a do original se ainda vale; senão, a padrão. O teto é conferido de novo.
 *
 * @param {string} tenantId
 * @param {{ dealId: string, orcamentoId: string }} alvo
 * @param {Autor & { excederTeto?: boolean }} autor
 */
export async function criarNovaVersao(tenantId, alvo, autor) {
  const [hoje, original] = await Promise.all([
    hojeDoTenant(tenantId),
    buscarOrcamento(tenantId, alvo),
  ]);

  if (!original) {
    throw naoEncontrado();
  }

  const validadeOriginal = dataDaColuna(original.validade);

  return criarOrcamento(
    tenantId,
    alvo.dealId,
    {
      itens: original.itens.map((item) => ({
        catalogoItemId: item.catalogo_item_id,
        nome: item.nome,
        quantidade: item.quantidade,
        precoUnitarioCentavos: item.preco_unitario_centavos,
        descontoPercentual: centesimosParaPercentual(item.desconto_centesimos),
      })),
      descontoGeralPercentual: centesimosParaPercentual(original.desconto_geral_centesimos),
      validade:
        validadeOriginal >= hoje
          ? validadeOriginal
          : somarDias(hoje, LIMITES_ORCAMENTO.VALIDADE_PADRAO_DIAS),
      observacoes: original.observacoes,
      excederTeto: autor.excederTeto === true,
    },
    { ...autor, copia: true },
  );
}

/**
 * Exclui um rascunho. O histórico fica (sem o vínculo com o orçamento, que deixa de existir).
 *
 * @param {string} tenantId
 * @param {{ dealId: string, orcamentoId: string }} alvo
 * @param {Autor} autor
 */
export async function excluirOrcamento(tenantId, alvo, autor) {
  const hoje = await hojeDoTenant(tenantId);
  const resultado = await comNegocioTravado(tenantId, alvo.dealId, async (tx, negocio) => {
    garantirNegocioEditavel(negocio);

    const antes = await orcamentoTravado(tx, tenantId, alvo);

    if (antes.situacao !== SITUACOES_GRAVADAS_ORCAMENTO.RASCUNHO) {
      throw conflito(MOTIVOS_ORCAMENTO.NAO_EDITAVEL, MENSAGENS_ORCAMENTO.NAO_EDITAVEL);
    }

    await inserirHistorico(tx, tenantId, {
      dealId: antes.deal_id,
      orcamentoId: antes.id,
      numero: antes.numero,
      acao: ACOES_DO_HISTORICO_ORCAMENTO.EXCLUIDO,
      usuarioId: autor.usuarioId,
      antes: retratoParaHistorico(antes),
      depois: null,
    });

    await publicarEventoDoOrcamento(tx, tenantId, {
      tipo: EVENTOS_ORCAMENTO.EXCLUIDO,
      linha: antes,
      situacao: situacaoEfetiva(antes.situacao, dataDaColuna(antes.validade), hoje),
      autorId: autor.usuarioId,
    });

    await apagarOrcamento(tx, tenantId, antes.id);

    return { removido: true };
  });

  if (!resultado) {
    throw negocioNaoEncontrado();
  }

  return resultado;
}

/**
 * O histórico do orçamento (quem, quando, antes/depois), mais novo primeiro.
 *
 * @param {string} tenantId
 * @param {{ dealId: string, orcamentoId: string }} alvo
 * @param {{ limite: number }} consulta
 */
export async function listarHistorico(tenantId, alvo, { limite }) {
  if (!(await buscarOrcamento(tenantId, alvo))) {
    throw naoEncontrado();
  }

  const linhas = await listarHistoricoDoOrcamento(tenantId, {
    orcamentoId: alvo.orcamentoId,
    limite,
  });

  return {
    itens: linhas.map((linha) => ({
      id: linha.id,
      acao: linha.acao,
      por: linha.usuario_id ? { id: linha.usuario_id, nome: linha.usuario_nome } : null,
      em: emIso(linha.created_at),
      antes: linha.antes,
      depois: linha.depois,
    })),
  };
}
