/**
 * @file Constantes das políticas do bot (S2-AJ05): a chave na configuração por tenant (S2-A18) e os
 * limites da lista de cidades. Fica em `constants.js` (a regra de números mágicos não vale aqui).
 */

/** Id estável (o que fica no banco): prefixo `atendimento.` (regra de `Module.configuracoes`). */
export const CHAVE_DAS_POLITICAS = 'atendimento.bot.politicas';

export const LIMITES_DAS_POLITICAS = Object.freeze({
  /** Cidades atendidas, no máximo. */
  CIDADES: 50,
  /** Tamanho do nome de uma cidade, depois de limpo. */
  CARACTERES_MIN: 2,
  CARACTERES_MAX: 60,
  /** Palavras no nome de uma cidade ("São José dos Campos" tem 4). */
  PALAVRAS_MAXIMAS: 4,
});
