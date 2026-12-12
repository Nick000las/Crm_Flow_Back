/**
 * @file Ferramenta `mover_etapa` (S2-A04, C13): move o negócio da conversa para outra etapa do
 * funil dele, pelo mesmo caminho de uma mudança por pessoa (campos obrigatórios, eventos e
 * histórico, com o BOT como autor). Decisão 7: a etapa do negócio e o estado do bot na conversa
 * são independentes; o bot nunca se cala sozinho. Ganho, perdido e a etapa que para o bot ao
 * entrar sempre pedem uma pessoa aprovando; aprovado, o movimento conta como dela.
 */
import { z } from 'zod';

import { ROLES } from '#shared/constants/index.js';

import { apiDoCrm, pausarOBotAoEntrarNaEtapa, pessoaDaConversa } from './api-do-crm.js';
import { AUTONOMIAS, LIMITES_DO_PEDIDO, TEMPO_DAS_FERRAMENTAS_DO_CRM } from './constants.js';

const etapaDoResultado = z.object({ chave: z.string(), nome: z.string(), categoria: z.string() });

const entrada = z.object({
  oportunidadeId: z
    .string()
    .uuid()
    .optional()
    .describe('o negócio; sem ele vale o negócio aberto da pessoa da conversa'),
  etapa: z
    .string()
    .trim()
    .min(1)
    .max(LIMITES_DO_PEDIDO.ETAPA)
    .describe('a etapa de destino, pela chave ou pelo nome, no funil do próprio negócio'),
  motivoPerda: z
    .string()
    .trim()
    .min(1)
    .max(LIMITES_DO_PEDIDO.MOTIVO_PERDA)
    .optional()
    .describe(
      'obrigatório quando a etapa de destino é de perda: a chave ou o nome de um motivo de perda da conta',
    ),
});

/** @param {Record<string, any>} e */
const pedidoAoCrm = (e) => ({
  etapa: e.etapa,
  ...(e.oportunidadeId ? { oportunidadeId: e.oportunidadeId } : {}),
  ...(e.motivoPerda ? { motivoPerda: e.motivoPerda } : {}),
});

/** @param {{ key: string, label: string, categoria: string }} etapa */
const daEtapa = (etapa) => ({ chave: etapa.key, nome: etapa.label, categoria: etapa.categoria });

export default {
  nome: 'mover_etapa',
  descricao:
    'Move o negócio da conversa para outra etapa do mesmo funil. Use a chave ou o nome da etapa. ' +
    'Ganho, perdido e etapas que passam o cliente para a equipe sempre dependem de uma pessoa ' +
    'aprovar; perdido exige o motivo.',
  entrada,
  saida: z.object({
    oportunidadeId: z.string().uuid(),
    mudou: z.boolean(),
    etapaAnterior: etapaDoResultado,
    etapaNova: etapaDoResultado,
    botPausado: z.boolean(),
  }),
  modulo: 'crm',
  feature: 'crm.assistente',
  acaoC2: 'oportunidade.mover',
  papel: ROLES.BOT,
  autonomiaPadrao: AUTONOMIAS.SOMBRA,
  autonomiaMaxima: AUTONOMIAS.AUTONOMO,
  reversivel: true,
  idempotente: true,
  timeoutMs: TEMPO_DAS_FERRAMENTAS_DO_CRM.MOVER_MS,

  /** Decisão 7: ganho, perdido e etapa que para o bot nunca andam sem uma pessoa. */
  async confirmacaoObrigatoria(ctx) {
    const movimento = await apiDoCrm().resolverMovimentoDeEtapa(ctx.ator, {
      ...pedidoAoCrm(ctx.entrada),
      pessoaId: pessoaDaConversa(ctx),
    });

    return movimento.exigeConfirmacaoHumana !== false;
  },

  async executar(ctx) {
    const pessoaId = pessoaDaConversa(ctx);
    const movida = await apiDoCrm().moverEtapaDaOportunidade(
      ctx.ator,
      { ...pedidoAoCrm(ctx.entrada), pessoaId },
      { aprovadoPorId: ctx.aprovadaPor },
    );
    // A pausa só existe se uma pessoa aprovou: o bot nunca se silencia sozinho.
    const botPausado =
      movida.pararBot && ctx.aprovadaPor
        ? await pausarOBotAoEntrarNaEtapa({
            tenantId: ctx.tenantId,
            conversaId: ctx.conversaId,
            usuarioId: ctx.aprovadaPor,
            etapa: movida.para?.label ?? null,
          })
        : false;

    return {
      oportunidadeId: movida.oportunidadeId,
      mudou: movida.mudou,
      etapaAnterior: daEtapa(movida.de),
      etapaNova: daEtapa(movida.para),
      botPausado,
    };
  },

  resumoParaHumano(e) {
    return e.motivoPerda
      ? `Mover o negócio para "${e.etapa}" (motivo da perda: ${e.motivoPerda})`
      : `Mover o negócio para a etapa "${e.etapa}"`;
  },
};
