/**
 * @file Chaves da configuração por tenant (S2-A18) que o motor de ferramentas usa: o modo
 * observação do bot (S2-A08, SOM-09) e o teto de desconto (S2-A10, VEN-08). O core guarda a
 * versão, o autor e a data de cada mudança (`configuracao_tenant_versao`, append-only); aqui só o
 * esquema e o padrão de fábrica.
 */
import { z } from 'zod';

import { LIMITES_DOS_VALORES } from './constants.js';

/** Ids estáveis (o que fica no banco). */
export const CHAVES_DO_MOTOR = Object.freeze({
  MODO_OBSERVACAO: 'atendimento.bot.modo_observacao',
  TETO_DE_DESCONTO: 'atendimento.vendas.teto_desconto',
});

const { CENTESIMOS_POR_PONTO, FOLGA_DO_PERCENTUAL, PERCENTUAL_MAXIMO } = LIMITES_DOS_VALORES;

const percentualSchema = z
  .number({
    required_error: 'Informe o percentual, de 0 a 100',
    invalid_type_error: 'Informe o percentual em número, de 0 a 100',
  })
  .finite('Informe o percentual em número, de 0 a 100')
  .min(0, 'O teto não pode ser negativo. Use 0 para não dar desconto')
  .max(PERCENTUAL_MAXIMO, `O teto vai até ${PERCENTUAL_MAXIMO}%`)
  .refine(
    (valor) =>
      Math.abs(Math.round(valor * CENTESIMOS_POR_PONTO) - valor * CENTESIMOS_POR_PONTO) <
      FOLGA_DO_PERCENTUAL,
    'Use no máximo 2 casas decimais (ex.: 10,5)',
  );

/** `{ ligado }`: ligado = o bot não responde nem age; só registra o que faria. */
export const modoObservacaoSchema = z
  .object({ ligado: z.boolean({ invalid_type_error: 'Escolha ligado ou desligado' }) })
  .strict();

/**
 * `{ percentualMaximo, porProduto }`. `percentualMaximo: null` = sem teto: nenhum desconto passa
 * (a ferramenta que dá desconto nem libera). O teto do produto vale no lugar do geral.
 */
export const tetoDeDescontoSchema = z
  .object({
    percentualMaximo: percentualSchema.nullable(),
    porProduto: z
      .array(
        z
          .object({
            produtoId: z.string().uuid('Produto inválido'),
            percentualMaximo: percentualSchema,
          })
          .strict(),
      )
      .max(
        LIMITES_DOS_VALORES.PRODUTOS_COM_TETO,
        `Defina teto próprio para no máximo ${LIMITES_DOS_VALORES.PRODUTOS_COM_TETO} produtos`,
      )
      .default([])
      .refine(
        (itens) => new Set(itens.map((item) => item.produtoId)).size === itens.length,
        'Cada produto aparece uma vez só',
      ),
  })
  .strict();

/** @type {import('#core/configuracao-tenant/registro.js').ChaveDeConfiguracao[]} */
export const CONFIGURACOES_DO_MOTOR = [
  {
    id: CHAVES_DO_MOTOR.MODO_OBSERVACAO,
    descricao:
      'Modo observação: o bot não responde nem age nas conversas; só registra na auditoria o que faria.',
    esquema: modoObservacaoSchema,
    versaoEsquema: 1,
    padroes: { generico: { ligado: false } },
  },
  {
    id: CHAVES_DO_MOTOR.TETO_DE_DESCONTO,
    descricao:
      'Teto de desconto que o bot pode dar, em percentual, geral e por produto. Sem teto, nenhum desconto.',
    esquema: tetoDeDescontoSchema,
    versaoEsquema: 1,
    padroes: { generico: { percentualMaximo: null, porProduto: [] } },
  },
];
