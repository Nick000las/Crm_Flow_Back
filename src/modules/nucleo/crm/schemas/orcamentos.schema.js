/**
 * @file Valida a entrada dos orçamentos do negócio (S2-D02): itens, quantidade, preço em centavos,
 * desconto em percentual com até 2 casas, validade e observações saneadas. Total, subtotal e
 * desconto em centavos não são aceitos: o back sempre calcula (o esquema é estrito).
 */
import { z } from 'zod';

import { TEXT_LIMITS } from '#shared/constants/index.js';
import { percentualParaCentesimos } from '#shared/dinheiro/teto-de-desconto.js';

import { LIMITES_ORCAMENTO, SITUACOES_GRAVADAS_ORCAMENTO } from '../constants.js';

const ZERO = 0;
const UM = 1;
const PADRAO_DA_DATA = /^\d{4}-\d{2}-\d{2}$/u;
const TAMANHO_DA_DATA = 10;
/** Controle e formatação invisível (Unicode Cc e Cf), que saem do texto; quebra e tabulação ficam. */
const INVISIVEL = /[\p{Cc}\p{Cf}]/u;
const PRESERVADOS = new Set(['\n', '\t']);
const QUEBRAS_REPETIDAS = /\n{3,}/gu;

const uuid = (mensagem) => z.string({ required_error: mensagem }).uuid(mensagem);

/**
 * Texto livre saneado: sem caractere de controle ou invisível, quebras normalizadas, no máximo
 * duas linhas em branco seguidas, sem espaço nas pontas. Vazio vira `null`.
 *
 * @param {string} texto
 */
export function sanearTexto(texto) {
  const limpo = texto
    .replaceAll('\r\n', '\n')
    .replaceAll('\r', '\n')
    .split('')
    .filter((caractere) => PRESERVADOS.has(caractere) || !INVISIVEL.test(caractere))
    .join('')
    .replaceAll(QUEBRAS_REPETIDAS, '\n\n')
    .trim();

  return limpo || null;
}

const percentual = (rotulo) =>
  z
    .number({ invalid_type_error: `Informe o ${rotulo} em número` })
    .refine(
      (valor) => percentualParaCentesimos(valor) !== null,
      `O ${rotulo} vai de 0 a 100, com até 2 casas decimais`,
    );

/** `AAAA-MM-DD` de uma data que existe no calendário. */
const data = z
  .string({ required_error: 'Informe a validade', invalid_type_error: 'Informe a validade' })
  .regex(PADRAO_DA_DATA, 'Use a data no formato AAAA-MM-DD')
  .refine((valor) => {
    const lida = new Date(`${valor}T00:00:00Z`);

    return (
      !Number.isNaN(lida.getTime()) && lida.toISOString().slice(ZERO, TAMANHO_DA_DATA) === valor
    );
  }, 'Data inválida');

const nomeDoItem = z
  .string({ invalid_type_error: 'Informe um nome válido' })
  // Teto do texto bruto; o limite do nome vale depois de saneado.
  .max(TEXT_LIMITS.TEXTO_EXTENSO, 'Nome do item longo demais')
  .transform(sanearTexto)
  .pipe(
    z
      .string({ invalid_type_error: 'Informe o nome do item' })
      .min(TEXT_LIMITS.NON_EMPTY_MIN_LENGTH, 'Informe o nome do item')
      .max(LIMITES_ORCAMENTO.NOME_MAXIMO, `Use até ${LIMITES_ORCAMENTO.NOME_MAXIMO} caracteres`),
  );

export const itemDoOrcamentoSchema = z
  .object({
    catalogoItemId: uuid('Item do catálogo inválido').nullable().optional().default(null),
    nome: nomeDoItem.optional(),
    quantidade: z
      .number({
        required_error: 'Informe a quantidade',
        invalid_type_error: 'Informe a quantidade em número',
      })
      .int('A quantidade é um número inteiro')
      .min(UM, 'A quantidade mínima é 1')
      .max(
        LIMITES_ORCAMENTO.QUANTIDADE_MAXIMA,
        `A quantidade máxima é ${LIMITES_ORCAMENTO.QUANTIDADE_MAXIMA}`,
      ),
    precoUnitarioCentavos: z
      .number({ invalid_type_error: 'Informe o preço em centavos' })
      .int('Informe o preço em centavos, em número inteiro')
      .min(ZERO, 'O preço não pode ser negativo')
      .max(LIMITES_ORCAMENTO.PRECO_MAXIMO_CENTAVOS, 'Preço acima do limite')
      .optional(),
    descontoPercentual: percentual('desconto').optional().default(ZERO),
  })
  .strict();

const observacoes = z
  .string({ invalid_type_error: 'Informe observações em texto' })
  .max(TEXT_LIMITS.TEXTO_EXTENSO, 'Observações longas demais')
  .transform(sanearTexto)
  .pipe(
    z
      .string()
      .max(
        LIMITES_ORCAMENTO.OBSERVACOES_MAXIMAS,
        `Use até ${LIMITES_ORCAMENTO.OBSERVACOES_MAXIMAS} caracteres`,
      )
      .nullable(),
  )
  .nullable();

const conteudo = {
  itens: z
    .array(itemDoOrcamentoSchema, { required_error: 'Inclua ao menos um item' })
    .min(UM, 'Inclua ao menos um item')
    .max(LIMITES_ORCAMENTO.ITENS_MAXIMOS, `Use até ${LIMITES_ORCAMENTO.ITENS_MAXIMOS} itens`),
  descontoGeralPercentual: percentual('desconto geral').optional().default(ZERO),
  validade: data,
  observacoes: observacoes.optional().default(null),
  excederTeto: z.boolean({ invalid_type_error: 'Informe sim ou não' }).optional().default(false),
};

export const criarOrcamentoBodySchema = z.object(conteudo).strict();

export const editarOrcamentoBodySchema = z
  .object({
    ...conteudo,
    versao: z
      .number({ required_error: 'Informe a versão', invalid_type_error: 'Informe a versão' })
      .int()
      .min(UM),
  })
  .strict();

export const mudarSituacaoBodySchema = z
  .object({
    situacao: z.enum(
      [
        SITUACOES_GRAVADAS_ORCAMENTO.ENVIADO,
        SITUACOES_GRAVADAS_ORCAMENTO.ACEITO,
        SITUACOES_GRAVADAS_ORCAMENTO.RECUSADO,
      ],
      { errorMap: () => ({ message: 'Use enviado, aceito ou recusado' }) },
    ),
    versao: z
      .number({ required_error: 'Informe a versão', invalid_type_error: 'Informe a versão' })
      .int()
      .min(UM),
    excederTeto: z.boolean({ invalid_type_error: 'Informe sim ou não' }).optional().default(false),
  })
  .strict();

/** Nova versão: o dono pode confirmar a exceção do teto (o teto pode ter baixado). */
export const novaVersaoBodySchema = z
  .object({
    excederTeto: z.boolean({ invalid_type_error: 'Informe sim ou não' }).optional().default(false),
  })
  .strict()
  .nullish()
  .transform((corpo) => corpo ?? { excederTeto: false });

export const orcamentoParamSchema = z.object({
  id: uuid('Id de negócio inválido'),
  orcamentoId: uuid('Id de orçamento inválido'),
});

export const historicoQuerySchema = z.object({
  limite: z.coerce
    .number()
    .int()
    .min(UM)
    .max(LIMITES_ORCAMENTO.HISTORICO_MAXIMO)
    .optional()
    .default(LIMITES_ORCAMENTO.HISTORICO_MAXIMO),
});

/**
 * Entrada de `criarOrcamentoRascunho` (C3 v3): sem exceção de teto (o bot nunca passa do teto) e
 * com validade opcional (padrão: hoje + 15 dias).
 */
export const rascunhoDaApiSchema = z
  .object({
    itens: conteudo.itens,
    descontoGeralPercentual: conteudo.descontoGeralPercentual,
    validade: data.optional(),
    observacoes: conteudo.observacoes,
  })
  .strict();

export const idDoOrcamentoSchema = uuid('Id de orçamento inválido');
