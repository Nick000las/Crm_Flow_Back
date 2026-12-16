/**
 * @file Configuração por tenant (S2-A18) do valor por mensagem de template da Meta, informado pelo
 * dono. Vazio por padrão: o sistema nunca inventa preço da Meta. Só declara e valida; quem lê e
 * grava é `#core/configuracao-tenant` (`PUT /configuracoes/atendimento.custos.meta`, só DONO).
 */
import { z } from 'zod';

import {
  CHAVE_DOS_CUSTOS_DA_META,
  LIMITES_DOS_CUSTOS as LIMITES,
  LISTA_DE_CATEGORIAS_DA_META,
  MENSAGENS_DOS_CUSTOS as MENSAGENS,
  MOEDA_DOS_CUSTOS,
} from './constants.js';

const escala = LIMITES.BASE_DECIMAL ** LIMITES.CASAS_DO_VALOR;

/** Reais por mensagem, até 4 casas; `null` = o dono não informou. */
const valorSchema = z
  .number({ invalid_type_error: MENSAGENS.VALOR_INVALIDO })
  .finite(MENSAGENS.VALOR_INVALIDO)
  .min(0, MENSAGENS.VALOR_NEGATIVO)
  .max(LIMITES.VALOR_MAXIMO_EM_REAIS, MENSAGENS.VALOR_ALTO)
  .refine(
    (valor) => Math.abs(valor * escala - Math.round(valor * escala)) < LIMITES.TOLERANCIA_DAS_CASAS,
    MENSAGENS.VALOR_INVALIDO,
  )
  .nullable();

export const custosDaMetaSchema = z
  .object({
    moeda: z.literal(MOEDA_DOS_CUSTOS).default(MOEDA_DOS_CUSTOS),
    valoresPorMensagem: z
      .object(Object.fromEntries(LISTA_DE_CATEGORIAS_DA_META.map((c) => [c, valorSchema])))
      .strict(),
  })
  .strict();

const padraoVazio = Object.freeze({
  moeda: MOEDA_DOS_CUSTOS,
  valoresPorMensagem: Object.freeze(
    Object.fromEntries(LISTA_DE_CATEGORIAS_DA_META.map((categoria) => [categoria, null])),
  ),
});

/** @type {import('#core/configuracao-tenant/registro.js').ChaveDeConfiguracao} */
export const CONFIGURACAO_DOS_CUSTOS_DA_META = {
  id: CHAVE_DOS_CUSTOS_DA_META,
  descricao:
    'Valor, em reais, que o dono paga por mensagem de template da Meta em cada categoria (marketing, utilidade, autenticação). Vazio por padrão; serve só para estimar o custo na tela de uso.',
  esquema: custosDaMetaSchema,
  versaoEsquema: 1,
  padroes: { generico: padraoVazio },
};

/**
 * O valor lido; fora do esquema, tudo vazio (a tela mostra só a contagem).
 *
 * @param {unknown} valor
 * @returns {{ moeda: 'BRL', valoresPorMensagem: Record<string, number | null> }}
 */
export function valoresDaMetaDoValor(valor) {
  const lido = custosDaMetaSchema.safeParse(valor);

  return /** @type {any} */ (lido.success ? lido.data : padraoVazio);
}
