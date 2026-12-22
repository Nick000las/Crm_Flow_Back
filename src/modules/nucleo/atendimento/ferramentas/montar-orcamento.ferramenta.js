/**
 * @file Ferramenta `montar_orcamento` (S2-D04, VEN-05, C13 sobre o C3 v3): monta (ou refaz) o
 * orçamento em RASCUNHO no negócio aberto da pessoa da conversa, com itens do catálogo escolhidos
 * pelo id numa lista curta que entra no prompt e a quantidade de cada um.
 *
 * - O preço nunca vem do modelo: a entrada só tem id, quantidade e o desconto geral; o CRM pega o
 *   preço do catálogo e calcula os totais (centavos, no back). Id fora da lista oferecida (de outro
 *   tenant, inativo, sem preço fixo, inventado): `entrada_invalida`, nada é gravado.
 * - A pessoa vem da conversa (código), nunca do texto: "faça o orçamento da Maria" não muda nada.
 * - Desconto: dentro do teto do dono (S2-A10) segue a autonomia escolhida, limitada pelo nível de
 *   "Aplicar desconto" (S3-A07); acima do teto (ou sem teto) sempre vira pedido de aprovação,
 *   e só roda se quem aprova for um DONO ativo (a exceção fica registrada no orçamento com ele). OPERADOR aprovando: `desconto_acima_do_teto`.
 * - Autonomia: padrão `sombra`; máximo `autonomo` (reversível: o orçamento é rascunho até o envio,
 *   que é outra ferramenta, sempre com aprovação). Não muda etapa nem cala o bot (decisão 7).
 * - Idempotência: o vínculo da chamada (0181) devolve o mesmo orçamento se a chamada repetir. Refaz
 *   só o rascunho que o PRÓPRIO bot montou nesta conversa; o de uma pessoa da equipe fica intacto.
 */
import { z } from 'zod';

import { ROLES } from '#shared/constants/index.js';

import {
  ultimoMontadoNaConversa,
  vincularOrcamento,
  vinculoDaChamada,
} from './adapters/orcamentos-do-bot.repository.js';
import { apiDoCrm, pessoaDaConversa } from './api-do-crm.js';
import { ASSUNTOS } from './assuntos.js';
import { AUTONOMIAS, CODIGOS_DA_FERRAMENTA } from './constants.js';
import { ErroDeFerramenta } from './erros.js';
import {
  ACOES_DO_ORCAMENTO_DO_BOT,
  LIMITES_DO_PEDIDO_DE_ORCAMENTO as L,
  NOMES_DAS_FERRAMENTAS_DO_ORCAMENTO,
  TEMPO_DAS_FERRAMENTAS_DO_ORCAMENTO,
} from './orcamento/constants.js';
import {
  formatarReais,
  itensDoResumo,
  percentualLegivel,
} from './orcamento/prompt-do-orcamento.js';
import {
  atorDoBotDoTenant,
  itensOferecidosParaOrcar,
} from './services/orcamento-da-rodada.service.js';

const C = CODIGOS_DA_FERRAMENTA;

/** `details.motivo` do CRM que a ferramenta traduz para o código do motor. */
const MOTIVOS_DO_CRM = Object.freeze({
  ACIMA_DO_TETO: 'desconto_acima_do_teto',
  APROVADOR_INVALIDO: 'aprovador_invalido',
  FORA_DO_CATALOGO: 'item_fora_do_catalogo',
  INDISPONIVEL: 'item_do_catalogo_indisponivel',
});

const entrada = z.object({
  itens: z
    .array(
      z
        .object({
          itemId: z.string().uuid(),
          quantidade: z.number().int().min(1).max(L.QUANTIDADE),
        })
        .strict(),
    )
    .min(1)
    .max(L.ITENS)
    .describe(
      'os itens do orçamento: [{ "itemId": id EXATO de uma linha de itens_para_orcar, "quantidade": inteiro }]; nunca invente id nem preço',
    ),
  descontoPercentual: z
    .number()
    .min(0)
    .max(L.PERCENTUAL)
    .optional()
    .describe('desconto geral em %, só se o cliente pediu; pode depender de aprovação'),
});

const saida = z.object({
  orcamentoId: z.string().uuid(),
  numero: z.number().int().positive(),
  criado: z.boolean(),
  situacao: z.string(),
  totalCentavos: z.number().int().nonnegative(),
});

/** @param {Record<string, any>} dados  a entrada validada */
const pedidoAoCrm = (dados) => ({
  itens: dados.itens.map((item) => ({ catalogoItemId: item.itemId, quantidade: item.quantidade })),
  ...(dados.descontoPercentual ? { descontoGeralPercentual: dados.descontoPercentual } : {}),
});

/** @param {unknown} erro */
const motivoDoCrm = (erro) => /** @type {any} */ (erro)?.details?.motivo ?? null;

/**
 * A prévia do CRM (itens do catálogo com preço, total e se o desconto cabe no teto).
 *
 * @param {any} ator
 * @param {Record<string, any>} dados
 */
async function previa(ator, dados) {
  return apiDoCrm().previaDoOrcamentoDoBot(ator, pedidoAoCrm(dados));
}

/**
 * Confere que todo id escolhido estava na lista curta oferecida ao modelo.
 *
 * @param {string} tenantId
 * @param {Record<string, any>} dados
 */
async function garantirItensOferecidos(tenantId, dados) {
  const oferecidos = new Set((await itensOferecidosParaOrcar(tenantId)).map((item) => item.id));

  if (!dados.itens.every((item) => oferecidos.has(item.itemId))) {
    throw new ErroDeFerramenta(C.ENTRADA_INVALIDA, { campos: ['itens'] });
  }
}

/** @type {import('./definicao.js').DefinicaoDeFerramenta} */
const montarOrcamento = {
  nome: NOMES_DAS_FERRAMENTAS_DO_ORCAMENTO.MONTAR,
  descricao:
    'Monta (ou refaz) o orçamento do cliente da conversa com itens da lista de itens para orçar, ' +
    'pelo id e pela quantidade. O sistema põe o preço do catálogo e calcula o total. Não envia ' +
    'ao cliente e não muda a etapa do negócio.',
  entrada,
  saida,
  modulo: 'crm',
  feature: 'crm.orcamentos',
  acaoC2: 'orcamento.criar',
  papel: ROLES.BOT,
  autonomiaPadrao: AUTONOMIAS.SOMBRA,
  autonomiaMaxima: AUTONOMIAS.AUTONOMO,
  reversivel: true,
  idempotente: true,
  timeoutMs: TEMPO_DAS_FERRAMENTAS_DO_ORCAMENTO.MONTAR_MS,

  /**
   * S3-A07: com desconto, o pedido também segue o nível de "Aplicar desconto" (só restringe). A
   * entrada pode vir crua do modelo (checagem antes do schema): qualquer desconto informado conta.
   */
  assuntos: (dados) => (dados?.descontoPercentual ? [ASSUNTOS.APLICAR_DESCONTO] : []),

  /** Desconto acima do teto do dono (ou sem teto) sempre pede uma pessoa aprovando. */
  async confirmacaoObrigatoria(ctx) {
    if (!ctx.entrada.descontoPercentual) {
      return false;
    }

    const { teto } = await previa(ctx.ator, ctx.entrada);

    return !teto.cabe;
  },

  async executar(ctx) {
    const pessoaId = pessoaDaConversa(ctx);
    const jaFeito = await vinculoDaChamada(ctx.tenantId, ctx.chaveIdempotencia);

    if (jaFeito) {
      return {
        orcamentoId: jaFeito.orcamentoId,
        numero: jaFeito.numero,
        criado: false,
        situacao: 'rascunho',
        totalCentavos: jaFeito.totalCentavos,
      };
    }

    await garantirItensOferecidos(ctx.tenantId, ctx.entrada);

    // Desconto acima do teto: só um DONO aprovando libera (o CRM confere o papel de novo).
    const acimaDoTeto =
      Boolean(ctx.entrada.descontoPercentual) && !(await previa(ctx.ator, ctx.entrada)).teto.cabe;

    if (acimaDoTeto && !ctx.aprovadaPor) {
      throw new ErroDeFerramenta(C.DESCONTO_ACIMA_DO_TETO);
    }

    const anterior = await ultimoMontadoNaConversa(ctx.tenantId, ctx.conversaId);
    let resultado;

    try {
      resultado = await apiDoCrm().montarOrcamentoPeloBot(ctx.ator, {
        ...pedidoAoCrm(ctx.entrada),
        pessoaId,
        ...(anterior ? { orcamentoId: anterior } : {}),
        ...(acimaDoTeto ? { donoQueAprovou: ctx.aprovadaPor } : {}),
      });
    } catch (erro) {
      const motivo = motivoDoCrm(erro);

      if (motivo === MOTIVOS_DO_CRM.ACIMA_DO_TETO || motivo === MOTIVOS_DO_CRM.APROVADOR_INVALIDO) {
        throw new ErroDeFerramenta(C.DESCONTO_ACIMA_DO_TETO, { cause: erro });
      }

      if (motivo === MOTIVOS_DO_CRM.FORA_DO_CATALOGO || motivo === MOTIVOS_DO_CRM.INDISPONIVEL) {
        throw new ErroDeFerramenta(C.ENTRADA_INVALIDA, { campos: ['itens'], cause: erro });
      }

      throw erro;
    }

    const { orcamento, criado } = resultado;

    await vincularOrcamento(ctx.tenantId, {
      conversaId: ctx.conversaId,
      chamadaId: ctx.chaveIdempotencia,
      orcamentoId: orcamento.id,
      acao: ACOES_DO_ORCAMENTO_DO_BOT.MONTADO,
      numero: orcamento.numero,
      totalCentavos: orcamento.totalCentavos,
    });

    return {
      orcamentoId: orcamento.id,
      numero: orcamento.numero,
      criado,
      situacao: orcamento.situacao,
      totalCentavos: orcamento.totalCentavos,
    };
  },

  /**
   * A prévia de cada pedido (itens com nome, total e teto), calculada pelo CRM com o catálogo de
   * agora: o texto de quem aprova nunca usa número vindo do modelo.
   */
  async contextoDoResumo(tenantId, entradas) {
    const ator = await atorDoBotDoTenant(tenantId);
    /** @type {Record<string, any>} */
    const previas = {};

    if (!ator) {
      return { previas };
    }

    await Promise.all(
      entradas.map(async (dados) => {
        const chave = JSON.stringify(dados ?? null);

        if (!Array.isArray(dados?.itens) || chave in previas) {
          return;
        }

        previas[chave] = await previa(ator, dados).catch(() => null);
      }),
    );

    return { previas };
  },

  resumoParaHumano(dados, saidaDaChamada, contexto) {
    const prevista = contexto?.previas?.[JSON.stringify(dados ?? null)] ?? null;

    if (saidaDaChamada?.numero) {
      return `Montou o orçamento nº ${saidaDaChamada.numero} (${formatarReais(saidaDaChamada.totalCentavos)})`;
    }

    if (!prevista) {
      return 'Montar um orçamento para o cliente (algum item não está mais disponível no catálogo)';
    }

    const desconto = dados?.descontoPercentual
      ? ` com ${percentualLegivel(dados.descontoPercentual)} de desconto`
      : '';
    const teto = prevista.teto.cabe
      ? ''
      : prevista.teto.tetoPercentual === null
        ? '. Não há teto de desconto: só o dono pode aprovar'
        : `. Passa do teto de ${percentualLegivel(prevista.teto.tetoPercentual)}: só o dono pode aprovar`;

    return `Montar orçamento: ${itensDoResumo(prevista.itens)}${desconto}, total ${formatarReais(prevista.totalCentavos)}${teto}`;
  },
};

export default montarOrcamento;
