/**
 * @file Chaves de configuração por tenant do CRM (S2-A18): esquema Zod versionado e padrão por
 * segmento do limite de funis (S2-017) e dos modelos de funil (S2-008). Só declara; quem lê e
 * grava é `#core/configuracao-tenant`. Nenhum uso do CRM troca para estas chaves aqui.
 */
import { z } from 'zod';

import { TEXT_LIMITS } from '#shared/constants/index.js';

import {
  CATEGORIAS_OBRIGATORIAS,
  CATEGORIAS_STATUS,
  CHAVE_DA_ETAPA_DO_ACEITE,
  CHAVES_CONFIG_CRM,
  DIAS_ESFRIAR,
  LIMITES_CONFIG_FUNIS,
  LIMITES_DA_ETAPA_DO_ACEITE,
  LIMITES_OPORTUNIDADE,
  LISTA_CATEGORIAS_STATUS,
  PADRAO_COR,
  PADROES_CONFIG_FUNIS,
  PROBABILIDADE_PADRAO,
  TIPOS_MODELO_FUNIL,
} from '../constants.js';

const PROBABILIDADE_MINIMA = 0;
const ID_MODELO = /^[a-z][a-z0-9_]*$/;
const NOMES_DAS_CATEGORIAS = Object.freeze({
  [CATEGORIAS_STATUS.ABERTO]: 'aberta',
  [CATEGORIAS_STATUS.GANHO]: 'de ganho',
  [CATEGORIAS_STATUS.PERDIDO]: 'de perda',
});

const enumDe = (valores, mensagem) =>
  z.enum(/** @type {[string, ...string[]]} */ ([...valores]), {
    errorMap: () => ({ message: mensagem }),
  });

const texto = (vazio, maximo) =>
  z
    .string({ required_error: vazio, invalid_type_error: vazio })
    .trim()
    .min(TEXT_LIMITS.NON_EMPTY_MIN_LENGTH, vazio)
    .max(maximo, `Use no máximo ${maximo} caracteres`);

export const limiteFunisSchema = z
  .number({
    required_error: 'Informe quantos funis a empresa pode ter',
    invalid_type_error: 'Informe um número inteiro de funis',
  })
  .int('Informe um número inteiro de funis')
  .min(LIMITES_CONFIG_FUNIS.LIMITE_MINIMO, 'A empresa precisa de ao menos 1 funil')
  .max(
    LIMITES_CONFIG_FUNIS.LIMITE_MAXIMO,
    `Use no máximo ${LIMITES_CONFIG_FUNIS.LIMITE_MAXIMO} funis`,
  );

const etapaSchema = z
  .object({
    nome: texto('Informe o nome da etapa', LIMITES_CONFIG_FUNIS.MAX_NOME),
    cor: z
      .string({ invalid_type_error: 'Informe uma cor válida' })
      .regex(PADRAO_COR, 'Use uma cor no formato #RRGGBB'),
    categoria: enumDe(LISTA_CATEGORIAS_STATUS, 'Escolha se a etapa é aberta, de ganho ou de perda'),
    probabilidade: z
      .number({ invalid_type_error: 'Informe um número de 0 a 100' })
      .int('Informe um número inteiro de 0 a 100')
      .min(PROBABILIDADE_MINIMA, 'Informe um número de 0 a 100')
      .max(LIMITES_OPORTUNIDADE.PROBABILIDADE_MAXIMA, 'Informe um número de 0 a 100'),
    diasParaEsfriar: z
      .number({ invalid_type_error: 'Informe os dias para esfriar ou deixe em branco' })
      .int('Informe um número inteiro de dias')
      .min(DIAS_ESFRIAR.MIN, `Use de ${DIAS_ESFRIAR.MIN} a ${DIAS_ESFRIAR.MAX} dias`)
      .max(DIAS_ESFRIAR.MAX, `Use de ${DIAS_ESFRIAR.MIN} a ${DIAS_ESFRIAR.MAX} dias`)
      .nullable(),
  })
  .strict()
  .superRefine((etapa, ctx) => {
    const fixa = PROBABILIDADE_PADRAO.FIXA[etapa.categoria];

    if (fixa !== undefined && etapa.probabilidade !== fixa) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['probabilidade'],
        message: `Etapa ${NOMES_DAS_CATEGORIAS[etapa.categoria]} tem sempre ${fixa}% de probabilidade`,
      });
    }

    if (etapa.categoria !== CATEGORIAS_STATUS.ABERTO && etapa.diasParaEsfriar !== null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['diasParaEsfriar'],
        message: 'Só etapa aberta esfria: deixe os dias em branco nas etapas de ganho e de perda',
      });
    }
  });

const modeloSchema = z
  .object({
    id: z
      .string({ required_error: 'Informe o código do modelo' })
      .max(LIMITES_CONFIG_FUNIS.MAX_ID_MODELO, 'Código do modelo muito longo')
      .regex(ID_MODELO, 'Use só letras minúsculas, números e "_" no código do modelo'),
    nome: texto('Informe o nome do modelo', LIMITES_CONFIG_FUNIS.MAX_NOME),
    tipo: enumDe(
      Object.values(TIPOS_MODELO_FUNIL),
      'Escolha se o modelo é de vendas ou de atendimento',
    ),
    efeito: texto('Explique em uma frase o efeito do modelo', LIMITES_CONFIG_FUNIS.MAX_EFEITO),
    etapas: z
      .array(etapaSchema, { invalid_type_error: 'Informe a lista de etapas' })
      .max(
        LIMITES_CONFIG_FUNIS.MAX_ETAPAS,
        `Use no máximo ${LIMITES_CONFIG_FUNIS.MAX_ETAPAS} etapas`,
      ),
  })
  .strict()
  .superRefine((modelo, ctx) => {
    for (const categoria of CATEGORIAS_OBRIGATORIAS) {
      if (!modelo.etapas.some((etapa) => etapa.categoria === categoria)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['etapas'],
          message: `Inclua ao menos uma etapa ${NOMES_DAS_CATEGORIAS[categoria]} para o funil funcionar`,
        });
      }
    }
  });

export const modelosFunilSchema = z
  .array(modeloSchema, { invalid_type_error: 'Informe a lista de modelos' })
  .min(1, 'Deixe ao menos um modelo para criar funis')
  .max(
    LIMITES_CONFIG_FUNIS.MAX_MODELOS,
    `Use no máximo ${LIMITES_CONFIG_FUNIS.MAX_MODELOS} modelos`,
  )
  .superRefine((modelos, ctx) => {
    const vistos = new Set();

    modelos.forEach((modelo, indice) => {
      if (vistos.has(modelo.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [indice, 'id'],
          message: 'Já existe um modelo com este código: use outro',
        });
      }

      vistos.add(modelo.id);
    });
  });

/**
 * S2-D04: a etapa do aceite do orçamento, uma por funil. Só o formato: funil e etapa que não
 * existem mais (ou desativados) não valem na hora do aceite (o card fica onde está).
 */
export const etapaDoAceiteSchema = z
  .object({
    etapas: z
      .array(
        z
          .object({
            pipelineId: z.string({ required_error: 'Informe o funil' }).uuid('Funil inválido'),
            etapa: z
              .string({ required_error: 'Informe a etapa' })
              .trim()
              .min(TEXT_LIMITS.NON_EMPTY_MIN_LENGTH, 'Informe a etapa')
              .max(LIMITES_DA_ETAPA_DO_ACEITE.CHAVE_DA_ETAPA, 'Etapa inválida'),
          })
          .strict(),
        { invalid_type_error: 'Informe a lista de funis' },
      )
      .max(
        LIMITES_DA_ETAPA_DO_ACEITE.FUNIS,
        `Use no máximo ${LIMITES_DA_ETAPA_DO_ACEITE.FUNIS} funis`,
      )
      .refine(
        (itens) => new Set(itens.map((item) => item.pipelineId)).size === itens.length,
        'Escolha uma etapa só por funil',
      ),
  })
  .strict();

/** @type {import('#core/configuracao-tenant/registro.js').ChaveDeConfiguracao[]} */
export const CONFIGURACOES_DO_CRM = [
  {
    id: CHAVES_CONFIG_CRM.LIMITE_FUNIS,
    descricao: 'Quantos funis a empresa pode ter, contando Vendas e Pós-venda.',
    esquema: limiteFunisSchema,
    versaoEsquema: 1,
    padroes: PADROES_CONFIG_FUNIS[CHAVES_CONFIG_CRM.LIMITE_FUNIS],
  },
  {
    id: CHAVES_CONFIG_CRM.MODELOS_FUNIL,
    descricao: 'Modelos oferecidos ao criar um funil, com as etapas e os valores sugeridos.',
    esquema: modelosFunilSchema,
    versaoEsquema: 1,
    padroes: PADROES_CONFIG_FUNIS[CHAVES_CONFIG_CRM.MODELOS_FUNIL],
  },
  {
    id: CHAVE_DA_ETAPA_DO_ACEITE,
    descricao:
      'Etapa para onde o negócio vai quando o cliente aceita o orçamento pela conversa, por funil.',
    esquema: etapaDoAceiteSchema,
    versaoEsquema: 1,
    padroes: { generico: { etapas: [] } },
  },
];
