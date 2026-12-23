/**
 * @file A configuração da pontuação por tenant (S2-A18): o esquema Zod versionado, o padrão por
 * segmento (tatuagem e clínica pesam o agendamento e o orçamento de outro jeito) e a conferência
 * de faixas e degraus. Só declara e valida; quem lê e grava é `#core/configuracao-tenant`.
 */
import { z } from 'zod';

import { slugify } from '#shared/text/slugify.js';

import {
  CHAVE_DA_PONTUACAO,
  CORES_DA_FAIXA,
  INTENCOES_PONTUADAS,
  LIMITES_DA_PONTUACAO as LIMITES,
  MENSAGENS_DA_PONTUACAO as MENSAGENS,
  PADROES_DA_PONTUACAO,
} from './constants.js';

/**
 * @typedef {{ aPartirDeDias: number, pontos: number }} Degrau
 * @typedef {{ chave: string, rotulo: string, minimo: number, cor: string }} Faixa
 * @typedef {{
 *   base: number, campos: number, perguntouPreco: number, pediuOrcamento: number,
 *   pediuAgendamento: number, respondeuRapido: number, objecao: number, origemAnuncio: number,
 *   trocasPorMensagem: number, trocasMaximo: number,
 *   intencoes: Record<string, number>, semResposta: Degrau[],
 * }} Pesos
 * @typedef {{ ativo: boolean, pesos: Pesos, faixas: Faixa[] }} ConfiguracaoDaPontuacao
 */

const pontos = z
  .number({ required_error: MENSAGENS.PONTOS, invalid_type_error: MENSAGENS.PONTOS })
  .int(MENSAGENS.PONTOS)
  .min(LIMITES.PONTOS_MINIMO, MENSAGENS.PONTOS)
  .max(LIMITES.PONTOS_MAXIMO, MENSAGENS.PONTOS);

const intencoes = z
  .object(Object.fromEntries(INTENCOES_PONTUADAS.map((intencao) => [intencao, pontos])))
  .strict();

const degrau = z
  .object({
    aPartirDeDias: z
      .number({ invalid_type_error: 'Informe os dias' })
      .int('Informe os dias inteiros')
      .min(0, 'Os dias não podem ser negativos')
      .max(LIMITES.DIAS_MAXIMO, `Use no máximo ${LIMITES.DIAS_MAXIMO} dias`),
    pontos,
  })
  .strict();

const pesosSchema = z
  .object({
    base: pontos,
    campos: pontos,
    perguntouPreco: pontos,
    pediuOrcamento: pontos,
    pediuAgendamento: pontos,
    respondeuRapido: pontos,
    objecao: pontos,
    origemAnuncio: pontos,
    trocasPorMensagem: pontos,
    trocasMaximo: pontos,
    intencoes,
    semResposta: z
      .array(degrau)
      .min(1, 'Informe ao menos um degrau')
      .max(LIMITES.DEGRAUS_MAXIMO, `Use no máximo ${LIMITES.DEGRAUS_MAXIMO} degraus`)
      .superRefine((lista, ctx) => {
        if (lista[0]?.aPartirDeDias !== 0) {
          ctx.addIssue({ code: 'custom', message: MENSAGENS.DEGRAU_INICIAL, path: [0] });
        }

        lista.forEach((item, indice) => {
          if (indice > 0 && item.aPartirDeDias <= lista[indice - 1].aPartirDeDias) {
            ctx.addIssue({ code: 'custom', message: MENSAGENS.DEGRAU_ORDEM, path: [indice] });
          }
        });
      }),
  })
  .strict();

/** Chave da faixa a partir do rótulo, quando o cliente da API não mandou. @param {string} rotulo */
export function chaveDaFaixa(rotulo) {
  const chave = slugify(rotulo).slice(0, LIMITES.CHAVE_DA_FAIXA);

  return /^[a-z]/.test(chave) ? chave : `f_${chave}`.slice(0, LIMITES.CHAVE_DA_FAIXA);
}

const faixa = z
  .object({
    chave: z
      .string()
      .trim()
      .regex(/^[a-z][a-z0-9_]{0,19}$/, 'Use minúsculas, números e _')
      .optional(),
    rotulo: z
      .string({ required_error: 'Informe o nome da faixa' })
      .trim()
      .min(1, 'Informe o nome da faixa')
      .max(LIMITES.ROTULO_DA_FAIXA, `Use no máximo ${LIMITES.ROTULO_DA_FAIXA} caracteres`),
    minimo: z
      .number({ invalid_type_error: 'Informe de quantos pontos a faixa começa' })
      .int('Informe um número inteiro')
      .min(LIMITES.NOTA_MINIMA, 'Use de 0 a 100')
      .max(LIMITES.NOTA_MAXIMA, 'Use de 0 a 100'),
    cor: z.enum(/** @type {[string, ...string[]]} */ ([...CORES_DA_FAIXA]), {
      errorMap: () => ({ message: 'Escolha uma cor da lista' }),
    }),
  })
  .strict()
  .transform((item) => ({ ...item, chave: item.chave ?? chaveDaFaixa(item.rotulo) }));

const faixasSchema = z
  .array(faixa)
  .min(LIMITES.FAIXAS_MINIMO, `Use ao menos ${LIMITES.FAIXAS_MINIMO} faixas`)
  .max(LIMITES.FAIXAS_MAXIMO, `Use no máximo ${LIMITES.FAIXAS_MAXIMO} faixas`)
  .superRefine((lista, ctx) => {
    if (lista[0]?.minimo !== 0) {
      ctx.addIssue({ code: 'custom', message: MENSAGENS.FAIXA_INICIAL, path: [0, 'minimo'] });
    }

    lista.forEach((item, indice) => {
      if (indice > 0 && item.minimo <= lista[indice - 1].minimo) {
        ctx.addIssue({ code: 'custom', message: MENSAGENS.FAIXA_ORDEM, path: [indice, 'minimo'] });
      }

      const mesmoNome = (/** @type {{ chave: string, rotulo: string }} */ outra) =>
        outra.chave === item.chave || outra.rotulo.toLowerCase() === item.rotulo.toLowerCase();

      if (lista.findIndex(mesmoNome) !== indice) {
        ctx.addIssue({
          code: 'custom',
          message: MENSAGENS.FAIXA_CHAVE_REPETIDA,
          path: [indice, 'rotulo'],
        });
      }
    });
  });

/** O valor da chave: liga/desliga, os pesos e as faixas. */
export const pontuacaoSchema = z
  .object({
    ativo: z.boolean({ invalid_type_error: 'Escolha ligar ou desligar' }).default(true),
    pesos: pesosSchema,
    faixas: faixasSchema,
  })
  .strict();

const { PADRAO_GENERICO, PADRAO_CLINICA, PADRAO_TATUAGEM } = PADROES_DA_PONTUACAO;

export { PADRAO_GENERICO };

/** @type {import('#core/configuracao-tenant/registro.js').ChaveDeConfiguracao} */
export const CONFIGURACAO_DA_PONTUACAO = {
  id: CHAVE_DA_PONTUACAO,
  descricao:
    'Interesse do lead pela conversa (0 a 100): pesos de cada sinal, faixas (Frio, Morno, Quente) e liga/desliga. Só informação para a equipe.',
  esquema: pontuacaoSchema,
  versaoEsquema: 1,
  padroes: { generico: PADRAO_GENERICO, clinica: PADRAO_CLINICA, tatuagem: PADRAO_TATUAGEM },
};

/**
 * O valor lido (gravado pela rota, pela rota genérica do S2-A18 ou restaurado). Fora do esquema:
 * o padrão genérico, para a pontuação nunca quebrar uma rodada.
 *
 * @param {unknown} valor
 * @returns {ConfiguracaoDaPontuacao}
 */
export function configuracaoDoValor(valor) {
  const lido = pontuacaoSchema.safeParse(valor);

  return lido.success ? /** @type {ConfiguracaoDaPontuacao} */ (lido.data) : PADRAO_GENERICO;
}
