/**
 * @file Políticas estruturadas do bot (S2-AJ05), na camada de configuração por tenant (S2-A18):
 * o estilo de fechamento de turno (sempre conduzir ao próximo passo) e a regra geográfica (lista de
 * cidades atendidas e convite para visita presencial). O dono liga e desliga sem escrever
 * instrução; o que vai ao prompt sai de `prompt.js`, em uma linha curta fixa. Aqui só o contrato:
 * esquema estrito, padrão por segmento e a limpeza das cidades (texto de nome, nunca instrução).
 */
import { z } from 'zod';

import { SEGMENTOS } from '#core/configuracao-tenant/constants.js';

import { CHAVE_DAS_POLITICAS, LIMITES_DAS_POLITICAS } from './constants.js';

export { CHAVE_DAS_POLITICAS, LIMITES_DAS_POLITICAS };

/**
 * Nome de cidade: letras (com acento), espaço, ponto, apóstrofo e hífen; começa e termina em
 * letra. Sem dígito, aspas, quebra de linha, colchete ou dois-pontos, e no máximo as palavras de
 * `LIMITES_DAS_POLITICAS.PALAVRAS_MAXIMAS`: o nome vai ao prompt, então não pode trazer um texto de
 * instrução. Vai entre aspas no prompt, como dado.
 */
const PADRAO_DE_CIDADE = /^\p{L}[\p{L} .'-]*\p{L}$/u;

/** Mesma forma das outras listas do dono: sem caixa, sem acento e sem espaço repetido. */
export const chaveDaCidade = (cidade) =>
  cidade.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/gu, ' ').trim();

const cidadeSchema = z
  .string({
    required_error: 'Informe o nome da cidade',
    invalid_type_error: 'Cada cidade é um texto',
  })
  .transform((texto) => texto.trim().replace(/\s+/gu, ' '))
  .refine(
    (texto) =>
      texto.length >= LIMITES_DAS_POLITICAS.CARACTERES_MIN &&
      texto.length <= LIMITES_DAS_POLITICAS.CARACTERES_MAX,
    `Cada cidade tem de ${LIMITES_DAS_POLITICAS.CARACTERES_MIN} a ${LIMITES_DAS_POLITICAS.CARACTERES_MAX} letras`,
  )
  .refine(
    (texto) => PADRAO_DE_CIDADE.test(texto),
    'Use só o nome da cidade: letras, espaço, hífen, apóstrofo ou ponto',
  )
  .refine(
    (texto) => texto.split(' ').length <= LIMITES_DAS_POLITICAS.PALAVRAS_MAXIMAS,
    `Use o nome da cidade com até ${LIMITES_DAS_POLITICAS.PALAVRAS_MAXIMAS} palavras`,
  );

/**
 * `{ fechamento, geografia }`. Strict: chave desconhecida é 400. A regra geográfica ligada exige
 * ao menos uma cidade; sem cidade repetida (sem caixa nem acento).
 */
export const politicasSchema = z
  .object({
    fechamento: z
      .object({
        conduzirProximoPasso: z.boolean({ invalid_type_error: 'Escolha ligado ou desligado' }),
      })
      .strict(),
    geografia: z
      .object({
        ligada: z.boolean({ invalid_type_error: 'Escolha ligado ou desligado' }),
        convitePresencial: z.boolean({ invalid_type_error: 'Escolha ligado ou desligado' }),
        cidades: z
          .array(cidadeSchema)
          .max(
            LIMITES_DAS_POLITICAS.CIDADES,
            `Informe no máximo ${LIMITES_DAS_POLITICAS.CIDADES} cidades`,
          )
          .default([]),
      })
      .strict()
      .superRefine((geografia, contexto) => {
        if (geografia.ligada && geografia.cidades.length === 0) {
          contexto.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['cidades'],
            message: 'Informe ao menos uma cidade para ligar a regra geográfica',
          });
        }

        const vistas = new Set();

        geografia.cidades.forEach((cidade, indice) => {
          const chave = chaveDaCidade(cidade);

          if (vistas.has(chave)) {
            contexto.addIssue({
              code: z.ZodIssueCode.custom,
              path: ['cidades', indice],
              message: `“${cidade}” aparece mais de uma vez`,
            });
          }

          vistas.add(chave);
        });
      }),
  })
  .strict();

/**
 * Padrão de fábrica por segmento (S2-AJ05). Fechamento ligado em todos: é a heurística de venda
 * "todo turno termina com um próximo passo". A regra geográfica começa desligada (precisa da lista
 * do dono); o convite presencial vem ligado onde o atendimento é no local (clínica, tatuagem).
 */
const geografiaVazia = Object.freeze({ ligada: false, cidades: [] });

/** @type {import('#core/configuracao-tenant/registro.js').ChaveDeConfiguracao} */
export const CONFIGURACAO_DAS_POLITICAS = {
  id: CHAVE_DAS_POLITICAS,
  descricao:
    'Políticas do bot: estilo de fechamento de turno e regra geográfica (cidades atendidas e convite para visita presencial).',
  esquema: politicasSchema,
  versaoEsquema: 1,
  padroes: {
    [SEGMENTOS.GENERICO]: {
      fechamento: { conduzirProximoPasso: true },
      geografia: { ...geografiaVazia, convitePresencial: false },
    },
    [SEGMENTOS.CLINICA]: {
      fechamento: { conduzirProximoPasso: true },
      geografia: { ...geografiaVazia, convitePresencial: true },
    },
    [SEGMENTOS.TATUAGEM]: {
      fechamento: { conduzirProximoPasso: true },
      geografia: { ...geografiaVazia, convitePresencial: true },
    },
  },
};
