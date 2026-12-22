/**
 * @file Constantes da escolha do bot na agenda (S3-A05, AG-07): limites, o que falta escolher e
 * por quê. Ficam fora de `constants.js` da agenda para não misturar com o cadastro.
 */

/** Limites da escolha (o catálogo lido tem teto; as opções saem curtas). */
export const LIMITES_DA_ESCOLHA = Object.freeze({
  OPCOES_MAXIMAS: 5,
  SERVICOS_LIDOS: 500,
  RECURSOS_LIDOS: 1000,
  NOME_DA_OPCAO: 80,
});

/** O que falta escolher. */
export const CAMPOS_DA_ESCOLHA = Object.freeze({
  SERVICO: 'servico',
  UNIDADE: 'unidade',
  PROFISSIONAL: 'profissional',
});

/** Por que a escolha é pedida. */
export const MOTIVOS_DA_ESCOLHA = Object.freeze({
  /** Nada foi dito e há mais de uma opção. */
  ESCOLHER: 'escolher',
  /** O nome casa com mais de uma opção. */
  AMBIGUO: 'ambiguo',
  /** O nome não casa com nenhuma opção ativa. */
  NAO_ENCONTRADO: 'nao_encontrado',
  /** Existe, mas não atende o serviço (ou não na unidade escolhida). */
  NAO_ATENDE: 'nao_atende',
});
