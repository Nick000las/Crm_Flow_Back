/**
 * @file Casos de uso dos movimentos do financeiro (M7.1): baixa (parcial, juros, desconto,
 * idempotente pela chave), estorno, comprovante da baixa e transferência entre contas.
 */
import {
  excluirArquivo,
  guardarArquivo,
  urlAssinada,
} from '#core/armazenamento/armazenamento.js';
import { normalizarMime } from '#core/armazenamento/tipos.js';
import {
  AppError,
  erroDeConflito,
  erroDeValidacao,
  erroNaoEncontrado,
} from '#core/errors/app-error.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import * as repositorio from '../adapters/movimentos.repository.js';
import { MENSAGENS, MIMES_DO_COMPROVANTE, MODULO_FINANCEIRO } from '../constants.js';
import { conferirContasAtivas } from './cadastros.service.js';
import { acertarComissoes, comissoesDe, gerarComissoes } from './comissao.service.js';
import { hojeNoTenant } from './contexto.js';

/**
 * @typedef {import('./contexto.js').Contexto} Contexto
 * @typedef {import('../adapters/movimentos.repository.js').LinhaDeBaixa} LinhaDeBaixa
 */

/**
 * A baixa como sai na API: sem a chave do pedido nem o id interno do arquivo.
 *
 * @param {LinhaDeBaixa} baixa
 */
export function baixaParaApi(baixa) {
  const saida = { ...baixa };

  delete saida.comprovanteArquivoId;
  delete saida.chave;

  return saida;
}



/**
 * A data do movimento: a informada, ou hoje no fuso do tenant. Nunca futura.
 *
 * @param {string} tenantId
 * @param {string | undefined} data
 */
async function dataDoMovimento(tenantId, data) {
  const hoje = await hojeNoTenant(tenantId);

  if (data && data > hoje) {
    throw erroDeValidacao('data', MENSAGENS.DATA_FUTURA);
  }

  return data ?? hoje;
}

/**
 * A data só pesa na chave repetida quando o pedido a trouxe: sem ela, a data é "hoje", e o
 * reenvio depois da meia-noite ainda é o mesmo pedido.
 *
 * @param {string} gravada
 * @param {string | undefined} pedida
 */
function mesmaData(gravada, pedida) {
  return pedida === undefined || gravada === pedida;
}

/**
 * A chave repetida só devolve a baixa que existe se o pedido for o mesmo; com outro lançamento,
 * conta, forma, valores ou data, é outro pedido com a chave errada (409).
 *
 * @param {LinhaDeBaixa} existente
 * @param {string} lancamentoId
 * @param {{ contaId: string, forma: string, valorCentavos: number, jurosCentavos: number,
 *   descontoCentavos: number, data?: string }} corpo
 */
function mesmaBaixa(existente, lancamentoId, corpo) {
  return (
    existente.lancamentoId === lancamentoId &&
    existente.contaId === corpo.contaId &&
    existente.forma === corpo.forma &&
    existente.valorCentavos === corpo.valorCentavos &&
    existente.jurosCentavos === corpo.jurosCentavos &&
    existente.descontoCentavos === corpo.descontoCentavos &&
    mesmaData(existente.data, corpo.data)
  );
}

/**
 * Dá baixa no lançamento. O valor abate o saldo; juros/multa é o a mais (não abate); desconto
 * abate sem mover dinheiro e só vale quitando: valor + desconto = saldo em aberto. Valor acima do
 * saldo é 400 (o excedente vai em juros). A mesma `chave` repetida devolve a baixa que existe
 * (`criada: false`), sem gravar outra. A baixa nova gera as comissões da conta (M7.4);
 * `semRegra` são as pessoas marcadas que nenhuma regra ativa alcança.
 *
 * @param {Contexto} ctx
 * @param {string} lancamentoId
 * @param {{
 *   chave: string, contaId: string, forma: string, valorCentavos: number,
 *   jurosCentavos: number, descontoCentavos: number, data?: string,
 * }} corpo
 */
export async function registrarBaixa(ctx, lancamentoId, corpo) {
  const { tenantId } = ctx;
  const data = await dataDoMovimento(tenantId, corpo.data);

  const { baixa, criada, resultado } = await repositorio.registrarBaixa(
    tenantId,
    { lancamentoId, chave: corpo.chave, contaId: corpo.contaId },
    ({ lancamento, conta, repetida }) => {
      if (repetida) {
        if (!mesmaBaixa(repetida, lancamentoId, corpo)) {
          throw erroDeConflito('chave', MENSAGENS.CHAVE_DE_OUTRO);
        }

        return { repetida };
      }

      if (!lancamento) {
        throw erroNaoEncontrado(MENSAGENS.LANCAMENTO_NAO_ENCONTRADO);
      }

      if (lancamento.excluido) {
        throw erroDeConflito('id', MENSAGENS.NA_LIXEIRA);
      }

      if (!conta || conta.arquivada) {
        throw erroDeValidacao('contaId', MENSAGENS.CONTA_INVALIDA);
      }

      const saldo = lancamento.valorCentavos - lancamento.abatidoCentavos;
      const abate = corpo.valorCentavos + corpo.descontoCentavos;

      if (saldo <= 0) {
        throw erroDeConflito('id', MENSAGENS.QUITADO);
      }

      if (abate > saldo) {
        throw erroDeValidacao('valorCentavos', MENSAGENS.ACIMA_DO_SALDO);
      }

      if (corpo.descontoCentavos > 0 && abate !== saldo) {
        throw erroDeValidacao('descontoCentavos', MENSAGENS.DESCONTO_QUITA);
      }

      return {
        forma: corpo.forma,
        valorCentavos: corpo.valorCentavos,
        jurosCentavos: corpo.jurosCentavos,
        descontoCentavos: corpo.descontoCentavos,
        data,
        criadoPor: ctx.userId,
      };
    },
    (tx, nova) => gerarComissoes(tx, tenantId, nova),
  );

  return {
    baixa: {
      ...baixaParaApi(baixa),
      comissoes: await comissoesDe(tenantId, { baixaId: baixa.id }),
      semRegra: resultado ?? [],
    },
    criada,
  };
}

/**
 * Estorno com motivo e autor. A baixa fica no histórico; o saldo do lançamento e da conta volta.
 * A comissão gerada é cancelada ou, se já teve pagamento, fica pendente para o DONO.
 *
 * @param {Contexto} ctx
 * @param {string} id
 * @param {string} motivo
 */
export async function estornarBaixa(ctx, id, motivo) {
  const resultado = await repositorio.estornarBaixa(
    ctx.tenantId,
    id,
    { usuarioId: ctx.userId, motivo },
    (tx, estorno) => acertarComissoes(tx, ctx.tenantId, estorno),
  );

  if (!resultado) {
    throw erroNaoEncontrado(MENSAGENS.BAIXA_NAO_ENCONTRADA);
  }

  if (resultado === 'ja_estornada') {
    throw erroDeConflito('id', MENSAGENS.JA_ESTORNADA);
  }

  const [baixa] = await repositorio.listarBaixas(ctx.tenantId, { id });

  return baixaParaApi(baixa);
}

/**
 * @param {string} tenantId
 * @param {string} id
 */
async function buscarBaixa(tenantId, id) {
  const [baixa] = await repositorio.listarBaixas(tenantId, { id });

  if (!baixa) {
    throw erroNaoEncontrado(MENSAGENS.BAIXA_NAO_ENCONTRADA);
  }

  return baixa;
}

/**
 * Um comprovante por baixa (PDF ou imagem): o novo troca o anterior, que é apagado. Baixa
 * estornada não recebe.
 *
 * @param {Contexto} ctx
 * @param {string} baixaId
 * @param {{ buffer: Uint8Array, mime: string, nome?: string }} arquivo
 */
export async function enviarComprovante(ctx, baixaId, arquivo) {
  const { tenantId } = ctx;
  const mime = normalizarMime(arquivo.mime);

  if (!MIMES_DO_COMPROVANTE.includes(mime)) {
    throw erroDeValidacao('mime', MENSAGENS.MIME_NAO_ACEITO);
  }

  if (arquivo.buffer.byteLength <= 0) {
    throw erroDeValidacao('tamanho', MENSAGENS.ARQUIVO_VAZIO);
  }

  const baixa = await buscarBaixa(tenantId, baixaId);

  if (baixa.estornadaEm) {
    throw erroDeConflito('id', MENSAGENS.ESTORNADA_SEM_COMPROVANTE);
  }

  const { arquivoId, estado } = await guardarArquivo({
    tenantId,
    modulo: MODULO_FINANCEIRO,
    mime,
    nome: arquivo.nome,
    buffer: arquivo.buffer,
  });

  if (estado !== 'disponivel') {
    await excluirArquivo({ tenantId, arquivoId });

    throw new AppError({
      statusCode: HTTP_STATUS.SERVICE_UNAVAILABLE,
      code: ERROR_CODES.EXTERNAL_SERVICE_UNAVAILABLE,
      message: MENSAGENS.INDISPONIVEL,
    });
  }

  let troca;

  try {
    troca = await repositorio.trocarComprovante(tenantId, baixaId, arquivoId);
  } catch (erro) {
    await excluirArquivo({ tenantId, arquivoId });

    throw erro;
  }

  // Estornada entre a leitura e a gravação: o arquivo novo não fica órfão.
  if (!troca) {
    await excluirArquivo({ tenantId, arquivoId });

    throw erroDeConflito('id', MENSAGENS.ESTORNADA_SEM_COMPROVANTE);
  }

  // A troca já valeu: falhar ao apagar o anterior não desfaz nada (a exclusão do C5 tenta de
  // novo nas pendentes), então não vira erro para quem enviou.
  if (troca.anterior) {
    await excluirArquivo({ tenantId, arquivoId: troca.anterior }).catch((erro) =>
      console.error(
        `[financeiro] comprovante anterior ${troca.anterior} não foi apagado: ${erro?.message}`,
      ),
    );
  }

  return { arquivoId };
}

/**
 * URL assinada (curta) do comprovante. O gancho `autorizarArquivo` do módulo confere o DONO.
 *
 * @param {Contexto} ctx
 * @param {string} baixaId
 */
export async function urlDoComprovante(ctx, baixaId) {
  const baixa = await buscarBaixa(ctx.tenantId, baixaId);

  if (!baixa.comprovanteArquivoId) {
    throw erroNaoEncontrado(MENSAGENS.COMPROVANTE_NAO_ENCONTRADO);
  }

  return urlAssinada({
    tenantId: ctx.tenantId,
    arquivoId: baixa.comprovanteArquivoId,
    ator: { tenantId: ctx.tenantId, usuarioId: ctx.userId, papel: ctx.role, origem: 'usuario' },
  });
}

/**
 * Transferência entre duas contas ativas. Não é receita nem despesa; a chave repetida devolve a
 * que existe (`criada: false`).
 *
 * @param {Contexto} ctx
 * @param {{
 *   chave: string, contaOrigemId: string, contaDestinoId: string, valorCentavos: number,
 *   data?: string, descricao?: string | null,
 * }} corpo
 */
export async function criarTransferencia(ctx, corpo) {
  const { tenantId } = ctx;
  const data = await dataDoMovimento(tenantId, corpo.data);

  await conferirContasAtivas(tenantId, {
    contaOrigemId: corpo.contaOrigemId,
    contaDestinoId: corpo.contaDestinoId,
  });

  const resultado = await repositorio.registrarTransferencia(tenantId, {
    chave: corpo.chave,
    contaOrigemId: corpo.contaOrigemId,
    contaDestinoId: corpo.contaDestinoId,
    valorCentavos: corpo.valorCentavos,
    data,
    descricao: corpo.descricao ?? null,
    criadoPor: ctx.userId,
  });
  const { transferencia } = resultado;
  const mesmoPedido =
    transferencia.contaOrigemId === corpo.contaOrigemId &&
    transferencia.contaDestinoId === corpo.contaDestinoId &&
    transferencia.valorCentavos === corpo.valorCentavos &&
    mesmaData(transferencia.data, corpo.data);

  // A chave repetida só devolve a que existe se o pedido for o mesmo.
  if (!resultado.criada && !mesmoPedido) {
    throw erroDeConflito('chave', MENSAGENS.CHAVE_DE_OUTRO);
  }

  return resultado;
}

/**
 * @param {Contexto} ctx
 * @param {{ contaId?: string, de?: string, ate?: string, page: number, perPage: number }} filtro
 */
export async function listarTransferencias(ctx, filtro) {
  const { itens, total } = await repositorio.listarTransferencias(ctx.tenantId, filtro);

  return { itens, total, page: filtro.page, perPage: filtro.perPage };
}

/**
 * @param {Contexto} ctx
 * @param {string} id
 * @param {string} motivo
 */
export async function estornarTransferencia(ctx, id, motivo) {
  const resultado = await repositorio.estornarTransferencia(ctx.tenantId, id, {
    usuarioId: ctx.userId,
    motivo,
  });

  if (!resultado) {
    throw erroNaoEncontrado(MENSAGENS.TRANSFERENCIA_NAO_ENCONTRADA);
  }

  if (resultado === 'ja_estornada') {
    throw erroDeConflito('id', MENSAGENS.JA_ESTORNADA);
  }

  return { id, estornada: true };
}
