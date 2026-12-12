/**
 * @file Ferramenta `transferir_para_equipe` (S2-AJ03 b, C13): quando o modelo julga o lead pronto,
 * passa a conversa para a equipe com um resumo escrito por ele (texto livre, saneado e curto) e o
 * motivo (lista fechada). Grava o transbordo pelo caminho do S1-D04 (o `conversa.transbordo` do
 * C1 continua) e, só se vier `etapaDestino`, move o negócio pela regra do `mover_etapa`.
 *
 * Decisão 7: a etapa do negócio e o estado do bot são independentes. O transbordo não mexe na
 * etapa; ganho e perdido nunca são movidos por aqui (a etapa é recusada e a transferência segue);
 * a etapa que para o bot só anda com uma pessoa aprovando (o pedido vira sugestão).
 *
 * Autonomia: padrão `sombra`, teto `autonomo`. É reversível: a equipe devolve a conversa ao bot
 * (S1-D07) e a etapa (aberta) volta como qualquer movimento; ganho e perdido, que não voltariam
 * tão fácil, ficam fora. É o mesmo efeito do transbordo que o modelo já decide sozinho hoje
 * (`decisao: transbordar`), agora com resumo e motivo. No piloto (modo sombra da conversa) tudo
 * vira sugestão de qualquer jeito.
 */
import { z } from 'zod';

import { mascararDadosSensiveis } from '../bot/protecao/mascarar.js';
import { MODULO_ATENDIMENTO } from '../constants.js';
import {
  FERRAMENTA_DE_TRANSFERENCIA,
  LIMITES_DA_TRANSFERENCIA as L,
  MOTIVOS_DA_TRANSFERENCIA,
  ROTULOS_DA_TRANSFERENCIA,
  SITUACOES_DA_ETAPA,
} from '../transbordo/constants.js';
import { transferirParaEquipe } from '../transbordo/services/transferencia.service.js';
import { apiDoCrm, pausarOBotAoEntrarNaEtapa } from './api-do-crm.js';
import { AUTONOMIAS } from './constants.js';

/** Categorias que fecham o negócio: nunca pela transferência (decisão 7). */
const CATEGORIAS_DE_FECHAMENTO = Object.freeze(['ganho', 'perdido']);
const MOTIVOS = /** @type {[string, ...string[]]} */ (Object.values(MOTIVOS_DA_TRANSFERENCIA));

// Controle (exceto quebra de linha) e formatação invisível, marcas dos blocos do prompt e espaços.
const CONTROLE = /(?:[^\P{Cc}\n]|\p{Cf})+/gu;
const MARCAS = /[<>]/gu;
const ESPACOS_NA_LINHA = /[^\S\n]+/gu;
const LINHAS_EM_BRANCO = /\n{3,}/gu;

/**
 * O resumo do modelo como vai à conversa e à auditoria: sem controle e sem `<` `>`, espaços
 * juntados, no máximo uma linha em branco seguida, e documentos e cartão mascarados (C11).
 *
 * @param {string} texto
 * @returns {string}
 */
export function sanearResumo(texto) {
  const limpo = texto
    .replace(CONTROLE, ' ')
    .replace(MARCAS, ' ')
    .replace(ESPACOS_NA_LINHA, ' ')
    .replace(/ ?\n ?/gu, '\n')
    .replace(LINHAS_EM_BRANCO, '\n\n')
    .trim();

  return /** @type {string} */ (mascararDadosSensiveis(limpo));
}

const entrada = z.object({
  resumo: z
    .string()
    .trim()
    .min(L.RESUMO_MINIMO)
    .max(L.RESUMO_MAXIMO)
    .transform(sanearResumo)
    .describe(
      'para o atendente, com as suas palavras (não um modelo pronto): o que o cliente quer, o ' +
        'que já foi dito (quantidade, prazo, cidade) e o que falta resolver',
    ),
  motivo: z.enum(MOTIVOS).describe('por que a equipe deve assumir agora'),
  etapaDestino: z
    .string()
    .trim()
    .min(1)
    .max(L.ETAPA)
    .optional()
    .describe(
      'opcional: a etapa do funil do negócio (chave ou nome) para onde ele deve ir; nunca Ganho ' +
        'nem Perdido. Sem ela, o negócio fica onde está',
    ),
});

const saida = z.object({
  transferida: z.boolean(),
  motivo: z.enum(MOTIVOS),
  etapa: z.object({
    situacao: z.enum(/** @type {[string, ...string[]]} */ (Object.values(SITUACOES_DA_ETAPA))),
    nome: z.string().nullable(),
  }),
  botPausado: z.boolean(),
});

/**
 * @typedef {import('./definicao.js').ContextoDaExecucao} ContextoDaExecucao
 * @typedef {{ situacao: string, nome: string | null }} EtapaDaTransferencia
 */

/** @param {string} situacao @param {string | null} [nome] @returns {EtapaDaTransferencia} */
const etapa = (situacao, nome = null) => ({ situacao, nome });

/**
 * O movimento pedido, sem gravar (C3 v3 `resolverMovimentoDeEtapa`, só lê).
 *
 * @param {Pick<ContextoDaExecucao, 'ator' | 'pessoaId'>} ctx
 * @param {string} etapaDestino
 */
const resolverMovimento = (ctx, etapaDestino) =>
  apiDoCrm().resolverMovimentoDeEtapa(ctx.ator, { etapa: etapaDestino, pessoaId: ctx.pessoaId });

/**
 * Move o negócio da pessoa para a etapa pedida, se a regra deixa. Nunca lança: a etapa é um
 * complemento, e a transferência não se perde por ela.
 *
 * @param {ContextoDaExecucao} ctx
 * @returns {Promise<{ etapa: EtapaDaTransferencia, botPausado: boolean }>}
 */
async function moverSePermitido(ctx) {
  const etapaDestino = /** @type {string | undefined} */ (ctx.entrada.etapaDestino);

  if (!etapaDestino) {
    return { etapa: etapa(SITUACOES_DA_ETAPA.NAO_PEDIDA), botPausado: false };
  }

  if (!ctx.pessoaId) {
    return { etapa: etapa(SITUACOES_DA_ETAPA.NAO_MOVIDA), botPausado: false };
  }

  try {
    const movimento = await resolverMovimento(ctx, etapaDestino);
    const nome = movimento.para?.label ?? null;

    if (CATEGORIAS_DE_FECHAMENTO.includes(movimento.para?.categoria)) {
      return { etapa: etapa(SITUACOES_DA_ETAPA.RECUSADA, nome), botPausado: false };
    }

    // Defesa: o motor já fez disto uma sugestão (`confirmacaoObrigatoria`); sem pessoa, não move.
    if (movimento.exigeConfirmacaoHumana && !ctx.aprovadaPor) {
      return { etapa: etapa(SITUACOES_DA_ETAPA.RECUSADA, nome), botPausado: false };
    }

    const movida = await apiDoCrm().moverEtapaDaOportunidade(
      ctx.ator,
      { etapa: etapaDestino, pessoaId: ctx.pessoaId },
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
      etapa: etapa(
        movida.mudou ? SITUACOES_DA_ETAPA.MOVIDA : SITUACOES_DA_ETAPA.MESMA_ETAPA,
        movida.para?.label ?? nome,
      ),
      botPausado,
    };
  } catch {
    // Sem negócio aberto, etapa inexistente, sem `oportunidade.mover`, CRM fora: não move.
    return { etapa: etapa(SITUACOES_DA_ETAPA.NAO_MOVIDA), botPausado: false };
  }
}

/** @type {import('./definicao.js').DefinicaoDeFerramenta} */
const transferirParaEquipeFerramenta = {
  nome: FERRAMENTA_DE_TRANSFERENCIA,
  descricao:
    'Passa a conversa para a equipe quando o cliente está pronto (qualificado, pediu orçamento, ' +
    'quer fechar ou agendar) ou precisa de uma pessoa. Escreva o resumo com as suas palavras. ' +
    'Continue respondendo ao cliente normalmente, dizendo que a equipe vai seguir. Só informe ' +
    'etapaDestino se o negócio deve mudar de etapa.',
  entrada,
  saida,
  modulo: MODULO_ATENDIMENTO,
  // Sem ação do C2: transferir não escreve no CRM. Mover a etapa confere `oportunidade.mover` no
  // próprio CRM (sem ela, a etapa fica `nao_movida` e a transferência segue).
  acaoC2: null,
  autonomiaPadrao: AUTONOMIAS.SOMBRA,
  autonomiaMaxima: AUTONOMIAS.AUTONOMO,
  reversivel: true,
  idempotente: true,
  timeoutMs: L.TIMEOUT_MS,

  /**
   * Decisão 7: etapa que para o bot só com uma pessoa aprovando (erro na consulta também, lado
   * conservador). Sem etapa, com Ganho/Perdido (recusados na execução) ou sem pessoa (etapa não
   * movida), a transferência sozinha não exige aprovação além da autonomia do tenant.
   */
  async confirmacaoObrigatoria(ctx) {
    const etapaDestino = /** @type {string | undefined} */ (ctx.entrada.etapaDestino);

    if (!etapaDestino || !ctx.pessoaId) {
      return false;
    }

    // Etapa que o CRM não resolve (inexistente, perdido sem motivo, sem negócio): a execução também
    // não resolve e não move (`nao_movida`), e o CRM recusa sozinho a etapa que pede uma pessoa.
    // Segurar a transferência por isso calaria o pedido de ajuda à toa.
    const movimento = await resolverMovimento(ctx, etapaDestino).catch(() => null);

    if (!movimento || CATEGORIAS_DE_FECHAMENTO.includes(movimento.para?.categoria)) {
      return false;
    }

    return movimento.exigeConfirmacaoHumana !== false;
  },

  async executar(ctx) {
    const motivo = /** @type {string} */ (ctx.entrada.motivo);
    // Primeiro a transferência (o essencial); a etapa é complemento e nunca derruba a chamada.
    const transferida = await transferirParaEquipe({
      tenantId: ctx.tenantId,
      conversaId: ctx.conversaId,
      chamadaId: ctx.chaveIdempotencia,
      motivo,
    });
    const movimento = await moverSePermitido(ctx);

    return { transferida, motivo, ...movimento };
  },

  resumoParaHumano(e) {
    const rotulo = Object.hasOwn(ROTULOS_DA_TRANSFERENCIA, e.motivo)
      ? ROTULOS_DA_TRANSFERENCIA[e.motivo]
      : e.motivo;
    const destino = e.etapaDestino ? ` e mover o negócio para "${e.etapaDestino}"` : '';
    const resumo = String(e.resumo ?? '').slice(0, L.RESUMO_NA_APROVACAO);

    return `Passar a conversa para a equipe (${rotulo})${destino}. Resumo do Assistente: ${resumo}`;
  },
};

export default transferirParaEquipeFerramenta;
