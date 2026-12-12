/**
 * @file Valida a entrada das rotas das rotinas do bot (S2-A02): o id, o conteúdo da rotina
 * (título, quando usar, passo a passo, quando termina, ao terminar e ferramentas), a versão da
 * edição e a troca de ativa. As mensagens dizem o que fazer (sprint-2, seção 9, item 9).
 */
import { z } from 'zod';

import { NOME_DA_FERRAMENTA } from '#modules/nucleo/atendimento/ferramentas/constants.js';

import { AO_TERMINAR, AUTONOMIAS_NA_ROTINA, LIMITES_DAS_ROTINAS } from '../constants.js';
import { interativasSchema } from '../interativas.js';
import { SEGMENTOS_DOS_MODELOS } from '../modelos.js';

const L = LIMITES_DAS_ROTINAS;

/** Texto obrigatório com mínimo e máximo, aparado. */
const texto = ({ minimo, maximo, curto, longo }) =>
  z
    .string({ required_error: curto, invalid_type_error: curto })
    .trim()
    .min(minimo, curto)
    .max(maximo, longo);

const titulo = texto({
  minimo: L.TITULO_MINIMO,
  maximo: L.TITULO,
  curto: `Dê um título com pelo menos ${L.TITULO_MINIMO} letras, como "Orçamento de transplante"`,
  longo: `Use um título com até ${L.TITULO} caracteres`,
});

const quandoUsar = texto({
  minimo: L.QUANDO_USAR_MINIMO,
  maximo: L.QUANDO_USAR,
  curto: 'Diga quando o bot deve usar a rotina, como "quando o cliente pedir orçamento"',
  longo: `Resuma o "quando usar" em até ${L.QUANDO_USAR} caracteres`,
});

const passos = texto({
  minimo: L.PASSOS_MINIMO,
  maximo: L.PASSOS,
  curto: `Escreva o passo a passo com pelo menos ${L.PASSOS_MINIMO} caracteres`,
  longo: `O passo a passo cabe em até ${L.PASSOS} caracteres. Divida em duas rotinas se precisar`,
});

const quandoTermina = z
  .string({ invalid_type_error: 'Escreva quando a rotina termina ou deixe em branco' })
  .trim()
  .max(L.QUANDO_TERMINA, `Resuma quando a rotina termina em até ${L.QUANDO_TERMINA} caracteres`)
  .nullish()
  .transform((valor) => valor || null);

const aoTerminar = z.enum([AO_TERMINAR.VOLTAR_AO_FLUXO, AO_TERMINAR.TRANSBORDAR], {
  errorMap: () => ({
    message: 'Escolha se o bot volta ao atendimento normal ou passa para a equipe ao terminar',
  }),
});

const ferramenta = z
  .object({
    nome: z.string().regex(NOME_DA_FERRAMENTA, 'Ferramenta inválida'),
    autonomia: z.enum([AUTONOMIAS_NA_ROTINA.SOMBRA, AUTONOMIAS_NA_ROTINA.AUTONOMO], {
      errorMap: () => ({ message: 'Escolha "Pede minha aprovação" ou "Faz sozinho"' }),
    }),
  })
  .strict();

const ferramentas = z
  .array(ferramenta, { invalid_type_error: 'Escolha as ferramentas da lista' })
  .max(L.FERRAMENTAS, `Escolha até ${L.FERRAMENTAS} ferramentas por rotina`)
  .refine(
    (lista) => new Set(lista.map((item) => item.nome)).size === lista.length,
    'Cada ferramenta aparece uma vez só na rotina',
  );

/** `:id`. */
export const rotinaParamSchema = z
  .object({ id: z.string({ required_error: 'Rotina inválida' }).uuid('Rotina inválida') })
  .strict();

/** POST: cria (sem versão; ferramentas e ao terminar têm padrão). */
export const criarRotinaSchema = z
  .object({
    titulo,
    quandoUsar,
    passos,
    quandoTermina: quandoTermina.optional(),
    aoTerminar: aoTerminar.default(AO_TERMINAR.VOLTAR_AO_FLUXO),
    ferramentas: ferramentas.default([]),
    // S2-A12: opcional. Ausente = sem mensagens com botões (na edição, mantém as que já existem).
    interativas: interativasSchema.optional(),
  })
  .strict();

/** PUT: troca o conteúdo inteiro, com a versão que a tela leu. */
export const editarRotinaSchema = criarRotinaSchema
  .extend({
    versao: z
      .number({ required_error: 'Recarregue a rotina antes de salvar' })
      .int()
      .positive('Recarregue a rotina antes de salvar'),
  })
  .strict();

/** PUT `/ativa`. */
export const ativaSchema = z
  .object({
    ativa: z.boolean({
      required_error: 'Diga se a rotina fica ativa',
      invalid_type_error: 'Diga se a rotina fica ativa',
    }),
  })
  .strict();

/** POST `/previa`: o rascunho da tela (pode ser de uma rotina ainda não salva). */
export const previaSchema = criarRotinaSchema
  .extend({ id: z.string().uuid('Rotina inválida').optional() })
  .strict();

/** `GET .../rotinas/modelos?segmento=` (S2-A13): sem o filtro, todos os modelos. */
export const modelosQuerySchema = z
  .object({
    segmento: z
      .enum(SEGMENTOS_DOS_MODELOS, {
        errorMap: () => ({ message: 'Escolha o segmento: genérico, clínica ou tatuagem' }),
      })
      .optional(),
  })
  .strict();
