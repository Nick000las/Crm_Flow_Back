/**
 * @file Valida a entrada do catálogo estruturado (S2-AJ02): o item com composição, preço
 * especial com vigência e prazo, os filtros da lista e o texto da importação. As mesmas regras
 * valem para cada linha do CSV, com mensagens que dizem o que corrigir.
 */
import { z } from 'zod';

import { TEXT_LIMITS } from '#shared/constants/index.js';

import {
  ESTADOS_DA_LISTA,
  INCLUSOES,
  LIMITES_CATALOGO,
  LIMITES_CATALOGO_ESTRUTURADO as L,
  MIDIAS_POR_ITEM_MAXIMO,
  MOEDA_DO_CATALOGO,
  POLITICAS_DE_PRECO,
  TIPOS_DE_ITEM,
  UNIDADES_DO_PRAZO,
} from '../constants.js';

const MINIMO = TEXT_LIMITS.NON_EMPTY_MIN_LENGTH;
const ZERO = 0;

/** Texto opcional: vazio vira `null`. @param {number} maximo @param {string} rotulo */
const textoOpcional = (maximo, rotulo) =>
  z
    .string({ invalid_type_error: `Informe ${rotulo} como texto` })
    .trim()
    .max(maximo, `Use até ${maximo} caracteres em ${rotulo}`)
    .nullable()
    .optional()
    .transform((texto) => texto || null);

const centavos = (rotulo) =>
  z
    .number({
      required_error: `Informe ${rotulo} em centavos`,
      invalid_type_error: `Informe ${rotulo} em centavos`,
    })
    .int(`Informe ${rotulo} em centavos, em número inteiro (R$ 12,50 = 1250)`)
    .min(ZERO, `${rotulo} não pode ser negativo`)
    .max(LIMITES_CATALOGO.PRECO_MAXIMO_CENTAVOS, `${rotulo} acima do limite`);

const nome = z
  .string({
    required_error: 'Informe o nome do item',
    invalid_type_error: 'Informe um nome válido',
  })
  .trim()
  .min(MINIMO, 'Informe o nome do item')
  .max(LIMITES_CATALOGO.NOME_MAXIMO, `Use até ${LIMITES_CATALOGO.NOME_MAXIMO} caracteres no nome`);

const dataOpcional = z
  .string({ invalid_type_error: 'Informe a data no formato AAAA-MM-DD' })
  .datetime({ offset: true, message: 'Data inválida: use o formato AAAA-MM-DD' })
  .nullable()
  .optional()
  .transform((valor) => valor ?? null);

export const componenteSchema = z
  .object({
    nome: z
      .string({ required_error: 'Informe o nome do componente' })
      .trim()
      .min(MINIMO, 'Informe o nome do componente')
      .max(
        L.COMPONENTE_NOME_MAXIMO,
        `Use até ${L.COMPONENTE_NOME_MAXIMO} caracteres no componente`,
      ),
    inclusao: z.enum([INCLUSOES.INCLUSO, INCLUSOES.OPCIONAL, INCLUSOES.NAO_INCLUSO], {
      errorMap: () => ({ message: 'Escolha incluso, opcional ou não incluso' }),
    }),
    precoAdicionalCentavos: centavos('o preço adicional').nullable().optional().default(null),
    quantidade: z
      .number({ invalid_type_error: 'Informe a quantidade como número inteiro' })
      .int('Informe a quantidade como número inteiro')
      .min(MINIMO, 'A quantidade mínima é 1')
      .max(L.QUANTIDADE_MAXIMA, `A quantidade máxima é ${L.QUANTIDADE_MAXIMA}`)
      .nullable()
      .optional()
      .default(null),
  })
  .strict()
  .superRefine((componente, ctx) => {
    const opcional = componente.inclusao === INCLUSOES.OPCIONAL;

    if (opcional && componente.precoAdicionalCentavos === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['precoAdicionalCentavos'],
        message: 'Opcional precisa do preço adicional (use 0 se for sem custo)',
      });
    }

    if (!opcional && componente.precoAdicionalCentavos !== null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['precoAdicionalCentavos'],
        message: 'Só opcional tem preço adicional; incluso e não incluso ficam sem valor',
      });
    }
  });

const preco = z
  .object(
    {
      centavos: centavos('o preço'),
      aPartirDe: z
        .boolean({ invalid_type_error: 'Informe se o preço é "a partir de"' })
        .default(false),
    },
    { invalid_type_error: 'Informe o preço ou deixe vazio (sob consulta)' },
  )
  .strict()
  .nullable();

const precoEspecial = z
  .object({
    centavos: centavos('o preço especial'),
    inicio: dataOpcional,
    fim: dataOpcional,
  })
  .strict()
  .nullable();

const prazo = z
  .object({
    texto: z
      .string({ required_error: 'Descreva o prazo (ex.: "5 dias úteis após o pagamento")' })
      .trim()
      .min(MINIMO, 'Descreva o prazo (ex.: "5 dias úteis após o pagamento")')
      .max(L.PRAZO_TEXTO_MAXIMO, `Use até ${L.PRAZO_TEXTO_MAXIMO} caracteres no prazo`),
    valor: z
      .number({ invalid_type_error: 'Informe o prazo em número inteiro' })
      .int('Informe o prazo em número inteiro')
      .min(MINIMO, 'O prazo mínimo é 1')
      .max(L.PRAZO_VALOR_MAXIMO, `O prazo máximo é ${L.PRAZO_VALOR_MAXIMO}`)
      .nullable()
      .optional()
      .default(null),
    unidade: z
      .enum([UNIDADES_DO_PRAZO.DIAS, UNIDADES_DO_PRAZO.HORAS], {
        errorMap: () => ({ message: 'Use dias ou horas' }),
      })
      .nullable()
      .optional()
      .default(null),
  })
  .strict()
  .nullable();

/** Nomes repetidos na composição (sem diferenciar maiúscula, espaço nem acento). */
export function chaveDoComponente(texto) {
  return texto
    .normalize('NFD')
    .replaceAll(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replaceAll(/\s+/gu, ' ')
    .trim();
}

/**
 * As regras que cruzam campos: preço especial menor que o normal e com vigência em ordem; prazo
 * com valor e unidade juntos; componente sem repetição.
 *
 * @param {Record<string, any>} item
 * @param {z.RefinementCtx} ctx
 */
function regrasDoItem(item, ctx) {
  const problema = (path, message) => ctx.addIssue({ code: z.ZodIssueCode.custom, path, message });

  if (item.preco === null && item.precoEspecial) {
    problema(['precoEspecial', 'centavos'], 'Preço especial precisa de um preço normal');
  }

  if (item.preco && item.precoEspecial && item.precoEspecial.centavos >= item.preco.centavos) {
    problema(
      ['precoEspecial', 'centavos'],
      'O preço especial precisa ser menor que o preço normal',
    );
  }

  const { inicio, fim } = item.precoEspecial ?? {};

  if (inicio && fim && Date.parse(fim) <= Date.parse(inicio)) {
    problema(['precoEspecial', 'fim'], 'O fim do preço especial precisa ser depois do início');
  }

  if (item.prazo && (item.prazo.valor === null) !== (item.prazo.unidade === null)) {
    problema(
      ['prazo', item.prazo.valor === null ? 'valor' : 'unidade'],
      'Informe o número e a unidade do prazo juntos (ex.: 5 dias), ou nenhum dos dois',
    );
  }

  const vistos = new Map();

  (item.composicao ?? []).forEach((componente, indice) => {
    const chave = chaveDoComponente(componente.nome);

    if (vistos.has(chave)) {
      problema(
        ['composicao', indice, 'nome'],
        `"${componente.nome}" já está na composição: o mesmo componente não pode ser incluso e opcional ao mesmo tempo`,
      );
    }

    vistos.set(chave, indice);
  });
}

const camposDoItem = {
  nome,
  tipo: z.enum([TIPOS_DE_ITEM.PRODUTO, TIPOS_DE_ITEM.SERVICO], {
    errorMap: () => ({ message: 'Escolha produto ou serviço' }),
  }),
  codigo: textoOpcional(L.CODIGO_MAXIMO, 'o código'),
  categoria: textoOpcional(L.CATEGORIA_MAXIMA, 'a categoria'),
  descricaoCurta: textoOpcional(L.DESCRICAO_CURTA_MAXIMA, 'a descrição curta'),
  descricao: textoOpcional(LIMITES_CATALOGO.DESCRICAO_MAXIMA, 'a descrição'),
  preco: preco.optional().default(null),
  moeda: z
    .literal(MOEDA_DO_CATALOGO, { errorMap: () => ({ message: 'Por enquanto só reais (BRL)' }) })
    .optional()
    .default(MOEDA_DO_CATALOGO),
  unidade: textoOpcional(L.UNIDADE_MAXIMA, 'a unidade'),
  precoEspecial: precoEspecial.optional().default(null),
  composicao: z
    .array(componenteSchema, { invalid_type_error: 'Informe a composição como lista' })
    .max(L.COMPONENTES_POR_ITEM, `Use até ${L.COMPONENTES_POR_ITEM} componentes por item`)
    .optional()
    .default([]),
  prazo: prazo.optional().default(null),
  // Sem padrão: ausente = não mexe (a importação por CSV e clientes antigos não zeram o que a
  // tela configurou); na criação o banco usa 'mostrar' e lista vazia.
  politicaPreco: z
    .enum(Object.values(POLITICAS_DE_PRECO), {
      errorMap: () => ({ message: 'Escolha mostrar, só após o diagnóstico ou ocultar' }),
    })
    .optional(),
  midias: z
    .array(z.string().uuid('Id de arquivo inválido'), {
      invalid_type_error: 'Informe as mídias como lista',
    })
    .max(MIDIAS_POR_ITEM_MAXIMO, `Use até ${MIDIAS_POR_ITEM_MAXIMO} mídias por item`)
    .refine((ids) => new Set(ids).size === ids.length, 'Mídia repetida')
    .optional(),
  ativo: z.boolean({ invalid_type_error: 'Informe se o item está ativo' }).optional().default(true),
  ordem: z
    .number({ invalid_type_error: 'Informe a ordem como número inteiro' })
    .int('Informe a ordem como número inteiro')
    .min(ZERO, 'A ordem mínima é 0')
    .max(L.ORDEM_MAXIMA, `A ordem máxima é ${L.ORDEM_MAXIMA}`)
    .optional()
    .default(ZERO),
};

/** O item inteiro (criar, e cada linha da importação). */
export const itemEstruturadoSchema = z.object(camposDoItem).strict().superRefine(regrasDoItem);

/** Salvar é o item inteiro mais a versão que a pessoa abriu (trava de edição concorrente). */
export const salvarItemEstruturadoSchema = z
  .object({
    ...camposDoItem,
    versao: z
      .number({
        required_error: 'Informe a versão do item que você abriu',
        invalid_type_error: 'Informe a versão do item',
      })
      .int('Informe a versão do item')
      .min(MINIMO, 'Versão inválida'),
  })
  .strict()
  .superRefine(regrasDoItem);

export const itemEstruturadoIdSchema = z.object({
  id: z.string({ required_error: 'Informe o id do item' }).uuid('Id de item inválido'),
});

export const listarEstruturadosQuerySchema = z.object({
  busca: z
    .string()
    .trim()
    .max(LIMITES_CATALOGO.BUSCA_MAXIMA, 'Busca muito longa')
    .optional()
    .transform((texto) => texto || undefined),
  tipo: z
    .enum([TIPOS_DE_ITEM.PRODUTO, TIPOS_DE_ITEM.SERVICO], {
      errorMap: () => ({ message: 'Use tipo=produto ou tipo=servico' }),
    })
    .optional(),
  categoria: z
    .string()
    .trim()
    .max(L.CATEGORIA_MAXIMA, 'Categoria muito longa')
    .optional()
    .transform((texto) => texto || undefined),
  estado: z
    .enum(/** @type {[string, ...string[]]} */ (Object.values(ESTADOS_DA_LISTA)), {
      errorMap: () => ({ message: 'Use estado=atuais, ativos, inativos, arquivados ou todos' }),
    })
    .default(ESTADOS_DA_LISTA.ATUAIS),
  limite: z.coerce
    .number({ invalid_type_error: 'Informe um limite válido' })
    .int('Informe um limite inteiro')
    .min(MINIMO, 'O limite mínimo é 1')
    .max(L.LISTA_MAXIMA, `O limite máximo é ${L.LISTA_MAXIMA}`)
    .default(L.LISTA_MAXIMA),
});

export const importacaoBodySchema = z
  .object({
    texto: z
      .string({ required_error: 'Cole a tabela ou envie o conteúdo do CSV' })
      .min(MINIMO, 'Cole a tabela ou envie o conteúdo do CSV')
      .max(L.TEXTO_DA_IMPORTACAO, 'Arquivo grande demais: divida em partes de até 500 linhas'),
  })
  .strict();

/** `listarItensDoCatalogo` (C3, S2-AJ02): por ids e/ou só os ativos. */
export const listarItensDoCatalogoSchema = z
  .object({
    ids: z
      .array(z.string().uuid('Id de item inválido'), {
        invalid_type_error: 'Informe os ids como lista',
      })
      .max(L.LISTA_MAXIMA, `Peça até ${L.LISTA_MAXIMA} itens por vez`)
      .optional(),
    ativos: z
      .boolean({ invalid_type_error: 'Informe ativos como verdadeiro ou falso' })
      .default(true),
  })
  .strict()
  .default({});
