/**
 * @file Constantes das etiquetas de conversa (S2-A07, INB-20): a paleta fixa, os limites, a origem
 * do vínculo e os modos do filtro. Espelham os CHECKs das migrations 0125 e 0126.
 *
 * Etiqueta de CONVERSA não é tag de PESSOA: a tag vive no CRM (`aplicarTagsPeloBot`, fonte `crm`) e
 * segue a pessoa; a etiqueta organiza o inbox e vale só para a conversa em que foi posta.
 */
import { ROLES } from '#shared/constants/index.js';

/** Chaves da paleta (`etiquetas.cor`). A tela mapeia cada uma para uma cor do tema. */
export const PALETA_DE_ETIQUETAS = Object.freeze([
  'cinza',
  'vermelho',
  'laranja',
  'amarelo',
  'verde',
  'azul',
  'roxo',
  'rosa',
]);

/** Cor da etiqueta nova quando o dono não escolhe. */
export const COR_PADRAO_DA_ETIQUETA = 'cinza';

/** Limites (o catálogo e a conversa; o nome espelha o CHECK da 0125). */
export const LIMITES_DAS_ETIQUETAS = Object.freeze({
  POR_TENANT: 50,
  POR_CONVERSA: 10,
  NOME_MAXIMO: 30,
});

/** `conversa_etiquetas.origem`: quem pôs a etiqueta. */
export const ORIGENS_DA_ETIQUETA = Object.freeze({
  PESSOA: 'pessoa',
  BOT: 'bot',
});

/** Como várias etiquetas combinam no filtro: a conversa tem todas (`e`) ou ao menos uma (`ou`). */
export const MODOS_DO_FILTRO_DE_ETIQUETAS = Object.freeze({
  E: 'e',
  OU: 'ou',
});

/** Quem gerencia o catálogo (criar, renomear, cor, desativar): só o DONO. */
export const PAPEIS_QUE_GERENCIAM_ETIQUETAS = Object.freeze([ROLES.DONO]);

/** Resultado de `aplicarEtiqueta` e `removerEtiqueta` no repository (o service traduz em erro). */
export const RESULTADOS_DA_ETIQUETA = Object.freeze({
  APLICADA: 'aplicada',
  REMOVIDA: 'removida',
  JA_ESTAVA: 'ja_estava',
  SEM_CONVERSA: 'sem_conversa',
  SEM_ETIQUETA: 'sem_etiqueta',
  DESATIVADA: 'desativada',
  LIMITE_DA_CONVERSA: 'limite_da_conversa',
});

/** Mensagens públicas (a tela mostra como vêm). */
export const MENSAGENS_DAS_ETIQUETAS = Object.freeze({
  CONVERSA_NAO_ENCONTRADA: 'Conversa não encontrada',
  ETIQUETA_NAO_ENCONTRADA: 'Etiqueta não encontrada',
  ETIQUETA_DESATIVADA: 'Esta etiqueta está desativada. Reative-a em Atendimento → Etiquetas.',
  NOME_REPETIDO: 'Já existe uma etiqueta com este nome',
  LIMITE_DO_CATALOGO: `O catálogo chegou a ${LIMITES_DAS_ETIQUETAS.POR_TENANT} etiquetas. Desative alguma que não usa mais.`,
  LIMITE_DA_CONVERSA: `Uma conversa leva até ${LIMITES_DAS_ETIQUETAS.POR_CONVERSA} etiquetas. Tire alguma antes de pôr outra.`,
});
