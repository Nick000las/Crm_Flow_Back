/**
 * @file Contratos de entrada do financeiro (M7.1): cadastros, lançamentos, séries, baixas,
 * transferências e fluxo de caixa. Dinheiro sempre em centavos inteiros.
 */
import { z } from 'zod';

import { diaIsoSchema as diaIsoBase, paginacaoSchema } from '#shared/validators/index.js';

import {
  AGRUPAMENTOS_DO_FLUXO,
  ESCOPOS,
  FILTROS_DE_STATUS,
  FORMAS_DE_PAGAMENTO,
  FREQUENCIAS,
  LIMITES,
  MENSAGENS,
  NATUREZAS,
  TIPOS_DE_CATEGORIA,
  TIPOS_DE_SERIE,
} from '../constants.js';

const MIN_PARCELAS = 2;

/**
 * Datas de negócio entre 2000 e 2100: fora disso, a série de um ano extremo geraria datas que o
 * Postgres recusa (500), e nenhum lançamento real cai lá.
 */
const diaIsoSchema = diaIsoBase.refine(
  (dia) => dia >= LIMITES.PRIMEIRO_DIA && dia <= LIMITES.ULTIMO_DIA,
  { message: 'Use uma data entre 2000 e 2100' },
);
const CENTAVOS_INTEIROS = 'Informe o valor em centavos inteiros';

/** @param {string} campo */
const idSchema = (campo) =>
  z.string({ required_error: `Informe ${campo}` }).uuid(`${campo} inválido`);

const centavos = (minimo) =>
  z
    .number({ required_error: CENTAVOS_INTEIROS, invalid_type_error: CENTAVOS_INTEIROS })
    .int(CENTAVOS_INTEIROS)
    .min(minimo, minimo > 0 ? 'O valor tem de ser maior que zero' : 'O valor não pode ser negativo')
    .max(LIMITES.MAX_CENTAVOS, 'Valor acima do máximo');

const positivo = centavos(1);
const naoNegativo = centavos(0);

/** @param {number} maximo @param {string} rotulo */
const texto = (maximo, rotulo) =>
  z
    .string({ required_error: `Informe ${rotulo}`, invalid_type_error: `Informe ${rotulo}` })
    .trim()
    .min(1, `Informe ${rotulo}`)
    .max(maximo, `${rotulo} com no máximo ${maximo} caracteres`);

/** Texto opcional: vazio ou `null` apaga. */
const textoOpcional = (maximo, rotulo) =>
  z
    .string()
    .trim()
    .max(maximo, `${rotulo} com no máximo ${maximo} caracteres`)
    .transform((valor) => valor || null)
    .nullable()
    .optional();

const booleanoDaQuery = z
  .enum(['true', 'false'])
  .transform((valor) => valor === 'true')
  .optional();

const frequencia = z.enum(Object.values(FREQUENCIAS), {
  errorMap: () => ({ message: 'Frequência inválida' }),
});

/** @param {Record<string, unknown>} corpo */
const temAlgumCampo = (corpo) => Object.values(corpo).some((valor) => valor !== undefined);

export const idParamSchema = z.object({ id: idSchema('o id') });

export const criarCategoriaBodySchema = z.object({
  tipo: z.enum(Object.values(TIPOS_DE_CATEGORIA), {
    errorMap: () => ({ message: 'Tipo deve ser receita ou despesa' }),
  }),
  nome: texto(LIMITES.NOME, 'o nome'),
});

export const editarCategoriaBodySchema = z
  .object({ nome: texto(LIMITES.NOME, 'o nome').optional(), arquivada: z.boolean().optional() })
  .refine(temAlgumCampo, { message: 'Informe o que mudar' });

export const listarCategoriasQuerySchema = z.object({ incluirArquivadas: booleanoDaQuery });

export const criarContaBodySchema = z.object({
  nome: texto(LIMITES.NOME, 'o nome'),
  saldoInicialCentavos: centavos(-LIMITES.MAX_CENTAVOS).default(0),
});

export const editarContaBodySchema = z
  .object({
    nome: texto(LIMITES.NOME, 'o nome').optional(),
    saldoInicialCentavos: centavos(-LIMITES.MAX_CENTAVOS).optional(),
    arquivada: z.boolean().optional(),
  })
  .refine(temAlgumCampo, { message: 'Informe o que mudar' });

const repeticaoSchema = z.discriminatedUnion('tipo', [
  z.object({
    tipo: z.literal(TIPOS_DE_SERIE.PARCELAMENTO),
    parcelas: z
      .number({ invalid_type_error: 'Informe o número de parcelas' })
      .int('Informe o número de parcelas')
      .min(MIN_PARCELAS, `De ${MIN_PARCELAS} a ${LIMITES.MAX_PARCELAS} parcelas`)
      .max(LIMITES.MAX_PARCELAS, `De ${MIN_PARCELAS} a ${LIMITES.MAX_PARCELAS} parcelas`),
    frequencia,
  }),
  z.object({
    tipo: z.literal(TIPOS_DE_SERIE.RECORRENCIA),
    frequencia,
    termino: diaIsoSchema.nullable().optional(),
  }),
]);

/** Campos que todo lançamento aceita, na criação e na edição. */
const camposDescritivos = {
  descricao: texto(LIMITES.DESCRICAO, 'a descrição'),
  categoriaId: idSchema('a categoria'),
  categoriaDetalhe: textoOpcional(LIMITES.DETALHE_DA_CATEGORIA, 'O texto da categoria'),
  pessoaId: idSchema('a pessoa').nullable().optional(),
  contraparte: textoOpcional(LIMITES.CONTRAPARTE, 'Contraparte'),
  observacao: textoOpcional(LIMITES.OBSERVACAO, 'Observação'),
};

export const criarLancamentoBodySchema = z
  .object({
    natureza: z.enum(Object.values(NATUREZAS), {
      errorMap: () => ({ message: 'Natureza deve ser receber ou pagar' }),
    }),
    ...camposDescritivos,
    valorCentavos: positivo,
    vencimento: diaIsoSchema,
    repeticao: repeticaoSchema.optional(),
  })
  .superRefine((corpo, ctx) => {
    const { repeticao } = corpo;

    if (repeticao?.tipo === TIPOS_DE_SERIE.PARCELAMENTO && corpo.valorCentavos < repeticao.parcelas) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['valorCentavos'],
        message: MENSAGENS.PARCELAS_SEM_CENTAVOS,
      });
    }

    if (
      repeticao?.tipo === TIPOS_DE_SERIE.RECORRENCIA &&
      repeticao.termino &&
      repeticao.termino < corpo.vencimento
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['repeticao', 'termino'],
        message: MENSAGENS.TERMINO_ANTES,
      });
    }
  });

const escopo = z
  .enum(Object.values(ESCOPOS), { errorMap: () => ({ message: 'Escopo deve ser esta ou proximas' }) })
  .default(ESCOPOS.ESTA);

export const editarLancamentoBodySchema = z
  .object({
    escopo,
    descricao: camposDescritivos.descricao.optional(),
    categoriaId: camposDescritivos.categoriaId.optional(),
    categoriaDetalhe: camposDescritivos.categoriaDetalhe,
    pessoaId: camposDescritivos.pessoaId,
    contraparte: camposDescritivos.contraparte,
    observacao: camposDescritivos.observacao,
    valorCentavos: positivo.optional(),
    vencimento: diaIsoSchema.optional(),
  })
  .refine((corpo) => temAlgumCampo({ ...corpo, escopo: undefined }), {
    message: 'Informe o que mudar',
  });

export const escopoQuerySchema = z.object({ escopo });

export const listarLancamentosQuerySchema = paginacaoSchema.extend({
  natureza: z.enum(Object.values(NATUREZAS)).optional(),
  status: z.enum(FILTROS_DE_STATUS).optional(),
  vencimentoDe: diaIsoSchema.optional(),
  vencimentoAte: diaIsoSchema.optional(),
  categoriaId: idSchema('a categoria').optional(),
  pessoaId: idSchema('a pessoa').optional(),
  busca: z.string().trim().max(LIMITES.DESCRICAO).optional(),
  lixeira: booleanoDaQuery,
});

export const criarBaixaBodySchema = z
  .object({
    chave: idSchema('a chave do pedido'),
    contaId: idSchema('a conta'),
    forma: z.enum(FORMAS_DE_PAGAMENTO, {
      errorMap: () => ({ message: 'Forma de pagamento inválida' }),
    }),
    valorCentavos: naoNegativo,
    jurosCentavos: naoNegativo.default(0),
    descontoCentavos: naoNegativo.default(0),
    data: diaIsoSchema.optional(),
  })
  .refine((corpo) => corpo.valorCentavos + corpo.descontoCentavos > 0, {
    path: ['valorCentavos'],
    message: 'O valor tem de ser maior que zero',
  });

export const estornoBodySchema = z.object({ motivo: texto(LIMITES.MOTIVO, 'o motivo') });

export const criarTransferenciaBodySchema = z
  .object({
    chave: idSchema('a chave do pedido'),
    contaOrigemId: idSchema('a conta de origem'),
    contaDestinoId: idSchema('a conta de destino'),
    valorCentavos: positivo,
    data: diaIsoSchema.optional(),
    descricao: textoOpcional(LIMITES.DESCRICAO, 'Descrição'),
  })
  .refine((corpo) => corpo.contaOrigemId !== corpo.contaDestinoId, {
    path: ['contaDestinoId'],
    message: MENSAGENS.MESMA_CONTA,
  });

export const listarTransferenciasQuerySchema = paginacaoSchema.extend({
  contaId: idSchema('a conta').optional(),
  de: diaIsoSchema.optional(),
  ate: diaIsoSchema.optional(),
});

export const fluxoQuerySchema = z.object({
  de: diaIsoSchema.optional(),
  ate: diaIsoSchema.optional(),
  agrupar: z
    .enum(Object.values(AGRUPAMENTOS_DO_FLUXO), {
      errorMap: () => ({ message: 'Agrupe por dia, semana ou mes' }),
    })
    .default(AGRUPAMENTOS_DO_FLUXO.DIA),
  contaId: idSchema('a conta').optional(),
});

/** Extrato (M7.2): a conta vai na query, porque o corpo é o arquivo (multipart). */
export const importarExtratoQuerySchema = z.object({ contaId: idSchema('a conta') });

export const SITUACOES_DA_LINHA = Object.freeze(['pendente', 'conciliada', 'ignorada', 'todas']);

export const listarLinhasQuerySchema = paginacaoSchema.extend({
  contaId: idSchema('a conta').optional(),
  situacao: z
    .enum(SITUACOES_DA_LINHA, {
      errorMap: () => ({ message: 'Situação inválida: pendente, conciliada, ignorada ou todas' }),
    })
    .default('pendente'),
});

/**
 * Concilia com um lançamento (`lancamentoId` + `forma`: cria a baixa) ou com uma baixa que já
 * existe (`baixaId`); um dos dois, nunca os dois.
 */
export const conciliarBodySchema = z
  .object({
    lancamentoId: idSchema('o lançamento').optional(),
    baixaId: idSchema('a baixa').optional(),
    forma: z
      .enum(FORMAS_DE_PAGAMENTO, { errorMap: () => ({ message: 'Forma de pagamento inválida' }) })
      .optional(),
  })
  .superRefine((corpo, ctx) => {
    if (Boolean(corpo.lancamentoId) === Boolean(corpo.baixaId)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['lancamentoId'],
        message: 'Informe o lançamento ou a baixa, só um dos dois',
      });
    } else if (corpo.lancamentoId && !corpo.forma) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['forma'],
        message: 'Informe a forma de pagamento',
      });
    }
  });
