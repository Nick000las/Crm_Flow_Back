/**
 * @file Ferramenta `registrar_aceite_do_orcamento` (S2-D04, C13 sobre o C3 v3): o cliente disse na
 * conversa que aceita o orçamento enviado. O CRM passa o orçamento a "aceito" (histórico com o BOT
 * e evento C1 `orcamento.aceito`) e move o negócio para a etapa do aceite que o dono escolheu para
 * o funil (`crm.orcamentos.etapa_do_aceite`, em CRM > Configurações > Assistente).
 *
 * - Qual orçamento: o `orcamentoId` do bloco `<orcamento_da_conversa>` ou, sem ele, o vigente da
 *   pessoa da conversa na hora da execução. Só orçamento ENVIADO e dentro da validade; de outra
 *   pessoa, rascunho, recusado ou vencido: `entrada_invalida`. A pessoa vem do código.
 * - Autonomia: padrão e máximo `sombra` (`reversivel: false`): o aceite é final no CRM e o
 *   "aceito" do cliente pode ser ambíguo; uma pessoa confirma. Aprovado, o movimento conta como
 *   dela (decisão 7): ganho e etapa que para o bot andam, e a pausa do bot só sai por essa
 *   aprovação (precedência etapa × bot, S2-AJ04). Sem `oportunidade.mover` (C2), o aceite fica e
 *   o card não anda (`etapa.motivo = 'sem_permissao_de_mover'`).
 * - Idempotência: orçamento já aceito devolve `aceitoAgora: false` e não move nada; dois aceites ao
 *   mesmo tempo gravam um só (trava do negócio no CRM).
 * - Números (S2-AJ09): número e total vêm do CRM na saída; o modelo nunca manda valor.
 */
import { z } from 'zod';

import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';

import { apiDoCrm, pausarOBotAoEntrarNaEtapa, pessoaDaConversa } from './api-do-crm.js';
import { AUTONOMIAS, CODIGOS_DA_FERRAMENTA } from './constants.js';
import { ErroDeFerramenta } from './erros.js';
import {
  NOMES_DAS_FERRAMENTAS_DO_ORCAMENTO,
  TEMPO_DAS_FERRAMENTAS_DO_ORCAMENTO,
} from './orcamento/constants.js';
import { formatarReais } from './orcamento/prompt-do-orcamento.js';
import { atorDoBotDoTenant } from './services/orcamento-da-rodada.service.js';

const C = CODIGOS_DA_FERRAMENTA;
const UUID = /^[0-9a-f-]{36}$/iu;

const entrada = z.object({
  orcamentoId: z
    .string()
    .uuid()
    .optional()
    .describe(
      'o id do orçamento do bloco orcamento_da_conversa; sem ele, vale o orçamento atual do cliente. Nunca invente',
    ),
});

const saida = z.object({
  orcamentoId: z.string().uuid(),
  numero: z.number().int().positive(),
  totalCentavos: z.number().int().nonnegative(),
  aceitoAgora: z.boolean(),
  etapaMovida: z.boolean(),
  etapa: z.string().nullable(),
  motivoDaEtapa: z.string().nullable(),
  botPausado: z.boolean(),
});

/** @param {unknown} erro */
const status = (erro) => /** @type {any} */ (erro)?.statusCode ?? null;

/**
 * O orçamento pedido ou o vigente da pessoa agora. Sem nenhum: `entrada_invalida`.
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

/** @type {import('./definicao.js').DefinicaoDeFerramenta} */
const aceitarOrcamento = {
  nome: NOMES_DAS_FERRAMENTAS_DO_ORCAMENTO.ACEITAR,
  descricao:
    'Registra que o cliente aceitou o orçamento já enviado a ele (o do bloco orcamento_da_conversa). ' +
    'Use só quando o cliente disser claramente que aceita ou fecha aquele orçamento; na dúvida, ' +
    'pergunte. Nunca invente um id.',
  entrada,
  saida,
  modulo: 'crm',
  feature: 'crm.orcamentos',
  acaoC2: 'orcamento.aceitar',
  papel: ROLES.BOT,
  autonomiaPadrao: AUTONOMIAS.SOMBRA,
  autonomiaMaxima: AUTONOMIAS.SOMBRA,
  // O aceite é final no CRM e compromete a venda: o teto é "pede aprovação".
  reversivel: false,
  idempotente: true,
  timeoutMs: TEMPO_DAS_FERRAMENTAS_DO_ORCAMENTO.ACEITAR_MS,

  async executar(ctx) {
    const pessoaId = pessoaDaConversa(ctx);
    const orcamentoId = await orcamentoPedido(ctx, pessoaId);
    let aceite;

    try {
      aceite = await apiDoCrm().registrarAceiteDoOrcamento(
        ctx.ator,
        { pessoaId, orcamentoId },
        { aprovadoPorId: ctx.aprovadaPor ?? null },
      );
    } catch (erro) {
      // De outra pessoa, de outro tenant, rascunho, recusado ou vencido.
      if (
        [HTTP_STATUS.NOT_FOUND, HTTP_STATUS.BAD_REQUEST, HTTP_STATUS.CONFLICT].includes(
          status(erro),
        )
      ) {
        throw new ErroDeFerramenta(C.ENTRADA_INVALIDA, { campos: ['orcamentoId'], cause: erro });
      }

      throw erro;
    }

    // A pausa só existe se uma pessoa aprovou: o bot nunca se silencia sozinho (decisão 7).
    const botPausado =
      aceite.etapa.movida && aceite.etapa.pararBot && ctx.aprovadaPor
        ? await pausarOBotAoEntrarNaEtapa({
            tenantId: ctx.tenantId,
            conversaId: ctx.conversaId,
            usuarioId: ctx.aprovadaPor,
            etapa: aceite.etapa.para?.label ?? null,
          })
        : false;

    return {
      orcamentoId: aceite.orcamento.id,
      numero: aceite.orcamento.numero,
      totalCentavos: aceite.orcamento.totalCentavos,
      aceitoAgora: aceite.aceitoAgora,
      etapaMovida: aceite.etapa.movida,
      etapa: aceite.etapa.para?.label ?? null,
      motivoDaEtapa: aceite.etapa.motivo,
      botPausado,
    };
  },

  /** Número, total e a etapa do aceite de cada orçamento pedido, lidos no CRM (nunca do modelo). */
  async contextoDoResumo(tenantId, entradas) {
    const ator = await atorDoBotDoTenant(tenantId);
    const ids = [
      ...new Set(
        entradas
          .map((dados) => dados?.orcamentoId)
          .filter((id) => typeof id === 'string' && UUID.test(id)),
      ),
    ];
    /** @type {Record<string, { numero: number, totalCentavos: number, etapa: string | null }>} */
    const orcamentos = {};

    if (!ator) {
      return { orcamentos };
    }

    await Promise.all(
      ids.map(async (id) => {
        const previa = await apiDoCrm()
          .previaDoAceiteDoOrcamento(ator, id)
          .catch(() => null);

        if (previa) {
          orcamentos[id] = {
            numero: previa.numero,
            totalCentavos: previa.totalCentavos,
            etapa: previa.etapa?.label ?? null,
          };
        }
      }),
    );

    return { orcamentos };
  },

  resumoParaHumano(dados, saidaDaChamada, contexto) {
    const lido =
      saidaDaChamada?.numero !== undefined
        ? saidaDaChamada
        : (contexto?.orcamentos?.[String(dados?.orcamentoId)] ?? null);

    if (!lido) {
      return dados?.orcamentoId
        ? 'Registrar o aceite de um orçamento (ele não está mais disponível)'
        : 'Registrar que o cliente aceitou o orçamento atual dele';
    }

    const base = `Registrar o aceite do orçamento nº ${lido.numero} (${formatarReais(lido.totalCentavos)})`;

    return lido.etapa ? `${base} e mover o negócio para "${lido.etapa}"` : base;
  },
};

export default aceitarOrcamento;
