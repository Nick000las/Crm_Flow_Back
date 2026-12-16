/**
 * @file Constantes do custo mensal do atendimento (S2-H03): mensagens de template da Meta contadas
 * por categoria e uso de IA, mês a mês.
 */

/** Chave da configuração por tenant (S2-A18) com o valor por mensagem de cada categoria. */
export const CHAVE_DOS_CUSTOS_DA_META = 'atendimento.custos.meta';

/** Categorias de template da Meta cobradas por mensagem (`templates_canal.categoria`). */
export const CATEGORIAS_DA_META = Object.freeze({
  MARKETING: 'marketing',
  UTILITY: 'utility',
  AUTHENTICATION: 'authentication',
});

export const LISTA_DE_CATEGORIAS_DA_META = Object.freeze(Object.values(CATEGORIAS_DA_META));

export const LIMITES_DOS_CUSTOS = Object.freeze({
  /** Quantos meses a lista traz, do atual para trás. */
  MESES_PADRAO: 12,
  MESES_MAXIMO: 24,
  /** Valor por mensagem, em reais, com até 4 casas (a Meta cobra frações de centavo). */
  BASE_DECIMAL: 10,
  CASAS_DO_VALOR: 4,
  VALOR_MAXIMO_EM_REAIS: 1000,
  TOLERANCIA_DAS_CASAS: 1e-6,
});

export const MOEDA_DOS_CUSTOS = 'BRL';

export const MENSAGENS_DOS_CUSTOS = Object.freeze({
  VALOR_INVALIDO: 'Informe o valor em reais por mensagem (até 4 casas decimais), ou deixe vazio.',
  VALOR_NEGATIVO: 'O valor por mensagem não pode ser negativo.',
  VALOR_ALTO: 'Valor por mensagem acima do limite.',
  MESES_INVALIDOS: 'Informe quantos meses quer ver (de 1 a 24).',
  AVISO_DO_VALOR_INFORMADO: 'Valor informado por você, não é a fatura da Meta.',
});
