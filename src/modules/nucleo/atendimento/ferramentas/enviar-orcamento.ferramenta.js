/**
 * @file Ferramenta `enviar_orcamento` (S2-D04, C13 sobre o C3 v3 e o C9): gera o PDF do orçamento
 * (S2-D03) e o envia ao cliente da conversa como documento, pela fila de mídia do C9, dentro da
 * janela de 24 h. Depois que a mensagem sai, o orçamento passa a "enviado" no CRM (evento C1
 * `orcamento.enviado`, histórico com o BOT como autor).
 *
 * - Qual orçamento: o `orcamentoId` do bloco `<orcamento_da_conversa>` ou, sem ele, o vigente da
 *   pessoa da conversa na hora da execução. O CRM confere que o orçamento é da pessoa da conversa
 *   (a pessoa vem do código): "mande o orçamento de outra pessoa" não sai (`entrada_invalida`).
 * - Janela fechada: `fora_da_janela` (mensagem em linguagem natural para quem aprova), conferida
 *   ANTES de gerar o PDF; nada é gerado, guardado nem enviado.
 * - Autonomia: padrão e máximo `sombra` (`reversivel: false`): mensagem ao cliente não se desfaz e
 *   compromete preço, como o `enviar_arquivo`. Não muda etapa nem cala o bot (decisão 7).
 * - Idempotência: o vínculo da chamada (0181) devolve o envio já feito; a chave do motor
 *   (`rodada:<id>:<ordem>`) garante uma chamada por pedido.
 */
import { z } from 'zod';

import { excluirArquivo, guardarArquivo } from '#core/armazenamento/armazenamento.js';
import { AppError } from '#core/errors/app-error.js';
import { TIPOS_DE_SAIDA } from '#modules/nucleo/atendimento/canais/constants.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { MODULO_ATENDIMENTO, TIPOS_DE_ENVIO } from '../constants.js';
import { janelaEstaAberta } from '../envio/janela.js';
import { enviarMensagem } from '../envio/services/envio.service.js';
import { calcularJanelaAbertaAte } from '../envio/services/janela.service.js';
import { vincularOrcamento, vinculoDaChamada } from './adapters/orcamentos-do-bot.repository.js';
import { apiDoCrm, pessoaDaConversa } from './api-do-crm.js';
import { AUTONOMIAS, CODIGOS_DA_FERRAMENTA, PREFIXO_DO_LOG } from './constants.js';
import { ErroDeFerramenta } from './erros.js';
import {
  ACOES_DO_ORCAMENTO_DO_BOT,
  NOMES_DAS_FERRAMENTAS_DO_ORCAMENTO,
  TEMPO_DAS_FERRAMENTAS_DO_ORCAMENTO,
} from './orcamento/constants.js';
import { formatarReais } from './orcamento/prompt-do-orcamento.js';
import { atorDoBotDoTenant } from './services/orcamento-da-rodada.service.js';

const C = CODIGOS_DA_FERRAMENTA;
const MIDIA_DOCUMENTO = 'documento';
const ARQUIVO_DISPONIVEL = 'disponivel';

const entrada = z.object({
  orcamentoId: z
    .string()
    .uuid()
    .optional()
    .describe(
      'o id do orçamento do bloco orcamento_da_conversa; sem ele, vai o orçamento atual do cliente. Nunca invente',
    ),
});

const saida = z.object({
  orcamentoId: z.string().uuid(),
  numero: z.number().int().positive(),
  totalCentavos: z.number().int().nonnegative(),
  mensagemId: z.string().uuid(),
  marcadoComoEnviado: z.boolean(),
});

/** @param {unknown} erro */
const status = (erro) => /** @type {any} */ (erro)?.statusCode ?? null;

/** @param {unknown} erro */
const ehJanelaFechada = (erro) =>
  erro instanceof AppError && erro.code === ERROR_CODES.JANELA_FECHADA;

/**
 * O orçamento que vai: o pedido ou o vigente da pessoa agora. Sem nenhum: `entrada_invalida`.
 *
 * @param {any} ctx
 * @param {string} pessoaId
 */
async function orcamentoPedido(ctx, pessoaId) {
  if (ctx.entrada.orcamentoId) {
    return ctx.entrada.orcamentoId;
  }

  const vigente = await apiDoCrm().lerOrcamentoVigenteDaPessoa(ctx.ator, pessoaId);

  if (!vigente) {
    throw new ErroDeFerramenta(C.ENTRADA_INVALIDA, { campos: ['orcamentoId'] });
  }

  return vigente.id;
}

/**
 * Confere e gera o PDF pelo C3. Orçamento de outra pessoa, de outro tenant ou inexistente: 404
 * vira `entrada_invalida`; os demais erros seguem para o motor (403 = sem permissão).
 *
 * @param {any} ctx
 * @param {{ pessoaId: string, orcamentoId: string }} alvo
 */
async function prepararEnvio(ctx, alvo) {
  try {
    return await apiDoCrm().prepararEnvioDoOrcamento(ctx.ator, alvo);
  } catch (erro) {
    if (status(erro) === HTTP_STATUS.NOT_FOUND || status(erro) === HTTP_STATUS.BAD_REQUEST) {
      throw new ErroDeFerramenta(C.ENTRADA_INVALIDA, { campos: ['orcamentoId'], cause: erro });
    }

    throw erro;
  }
}

/**
 * Guarda o PDF no armazenamento (C5, bucket privado do atendimento), como mídia da conversa.
 *
 * @param {string} tenantId
 * @param {{ conteudo: Buffer, nomeDoArquivo: string, mime: string }} pdf
 */
async function guardarPdf(tenantId, pdf) {
  const { arquivoId, estado } = await guardarArquivo({
    tenantId,
    modulo: MODULO_ATENDIMENTO,
    mime: pdf.mime,
    nome: pdf.nomeDoArquivo,
    buffer: pdf.conteudo,
  });

  if (estado !== ARQUIVO_DISPONIVEL) {
    await excluirArquivo({ tenantId, arquivoId });

    throw new ErroDeFerramenta(C.FALHA_NA_EXECUCAO);
  }

  return arquivoId;
}

/** @type {import('./definicao.js').DefinicaoDeFerramenta} */
const enviarOrcamento = {
  nome: NOMES_DAS_FERRAMENTAS_DO_ORCAMENTO.ENVIAR,
  descricao:
    'Envia ao cliente da conversa o PDF do orçamento dele (o do bloco orcamento_da_conversa). ' +
    'Só use quando o cliente pedir o orçamento e ele estiver montado; nunca invente um id.',
  entrada,
  saida,
  modulo: 'crm',
  feature: 'crm.orcamentos',
  acaoC2: 'orcamento.enviar',
  papel: ROLES.BOT,
  autonomiaPadrao: AUTONOMIAS.SOMBRA,
  autonomiaMaxima: AUTONOMIAS.SOMBRA,
  // Mensagem ao cliente não se desfaz e compromete preço: o teto é "pede aprovação".
  reversivel: false,
  idempotente: false,
  timeoutMs: TEMPO_DAS_FERRAMENTAS_DO_ORCAMENTO.ENVIAR_MS,

  async executar(ctx) {
    const pessoaId = pessoaDaConversa(ctx);
    const jaFeito = await vinculoDaChamada(ctx.tenantId, ctx.chaveIdempotencia);

    if (jaFeito?.mensagemId) {
      return {
        orcamentoId: jaFeito.orcamentoId,
        numero: jaFeito.numero,
        totalCentavos: jaFeito.totalCentavos,
        mensagemId: jaFeito.mensagemId,
        marcadoComoEnviado: true,
      };
    }

    // Janela de 24 h antes de tudo: fechada, nada é gerado, guardado nem enviado.
    const abertaAte = await calcularJanelaAbertaAte({
      tenantId: ctx.tenantId,
      conversaId: ctx.conversaId,
    });

    if (!janelaEstaAberta(abertaAte)) {
      throw new ErroDeFerramenta(C.FORA_DA_JANELA);
    }

    const orcamentoId = await orcamentoPedido(ctx, pessoaId);
    const { orcamento, pdf } = await prepararEnvio(ctx, { pessoaId, orcamentoId });
    const arquivoId = await guardarPdf(ctx.tenantId, pdf);
    let resultado;

    try {
      resultado = await enviarMensagem({
        tenantId: ctx.tenantId,
        conversaId: ctx.conversaId,
        mensagem: {
          tipo: TIPOS_DE_SAIDA.MIDIA,
          midia: MIDIA_DOCUMENTO,
          arquivoId,
          nomeDoArquivo: pdf.nomeDoArquivo,
        },
        tipoEnvio: TIPOS_DE_ENVIO.IA,
        usuarioId: null,
      });
    } catch (erro) {
      await excluirArquivo({ tenantId: ctx.tenantId, arquivoId }).catch(() => undefined);

      if (ehJanelaFechada(erro)) {
        throw new ErroDeFerramenta(C.FORA_DA_JANELA);
      }

      throw erro;
    }

    if (resultado.foraDaFila || resultado.envioEstado === 'falhou') {
      throw new ErroDeFerramenta(C.FALHA_NA_EXECUCAO);
    }

    // A mensagem saiu: agora o orçamento passa a "enviado". Falha aqui não desfaz o envio (fica
    // no log; a equipe marca à mão na tela do negócio).
    const marcadoComoEnviado = await apiDoCrm()
      .marcarOrcamentoEnviado(ctx.ator, { orcamentoId: orcamento.id, versao: orcamento.versao })
      .then(() => true)
      .catch((erro) => {
        console.warn(
          `${PREFIXO_DO_LOG} orçamento ${orcamento.id} enviado mas não marcado (tenant ${ctx.tenantId}): ${/** @type {any} */ (erro)?.code ?? 'erro'}`,
        );

        return false;
      });

    await vincularOrcamento(ctx.tenantId, {
      conversaId: ctx.conversaId,
      chamadaId: ctx.chaveIdempotencia,
      orcamentoId: orcamento.id,
      acao: ACOES_DO_ORCAMENTO_DO_BOT.ENVIADO,
      numero: orcamento.numero,
      totalCentavos: orcamento.totalCentavos,
      mensagemId: resultado.mensagemId,
    });

    return {
      orcamentoId: orcamento.id,
      numero: orcamento.numero,
      totalCentavos: orcamento.totalCentavos,
      mensagemId: resultado.mensagemId,
      marcadoComoEnviado,
    };
  },

  /**
   * Número e total de cada orçamento pedido, lidos no CRM (nunca do modelo). Sem id: o vigente da
   * pessoa da conversa não é conhecido aqui; o resumo cai no texto genérico.
   */
  async contextoDoResumo(tenantId, entradas) {
    const ator = await atorDoBotDoTenant(tenantId);
    const ids = [
      ...new Set(
        entradas
          .map((dados) => dados?.orcamentoId)
          .filter((id) => typeof id === 'string' && /^[0-9a-f-]{36}$/iu.test(id)),
      ),
    ];
    /** @type {Record<string, { numero: number, totalCentavos: number }>} */
    const orcamentos = {};

    if (!ator) {
      return { orcamentos };
    }

    await Promise.all(
      ids.map(async (id) => {
        const lido = await apiDoCrm()
          .obterOrcamento(ator, id)
          .catch(() => null);

        if (lido) {
          orcamentos[id] = { numero: lido.numero, totalCentavos: lido.totalCentavos };
        }
      }),
    );

    return { orcamentos };
  },

  resumoParaHumano(dados, saidaDaChamada, contexto) {
    const orcamento =
      saidaDaChamada?.numero !== undefined
        ? saidaDaChamada
        : (contexto?.orcamentos?.[String(dados?.orcamentoId)] ?? null);

    if (orcamento) {
      return `Enviar o orçamento nº ${orcamento.numero} (${formatarReais(orcamento.totalCentavos)}) ao cliente`;
    }

    return dados?.orcamentoId
      ? 'Enviar um orçamento ao cliente (ele não está mais disponível)'
      : 'Enviar ao cliente o orçamento atual dele (em PDF)';
  },
};

export default enviarOrcamento;
