/**
 * @file Constantes das respostas rápidas do inbox (S2-G03, INB-05): limites, variáveis do contato
 * e mensagens. Espelham os CHECKs da migration 0196.
 */
import { ROLES } from '#shared/constants/index.js';

/** Limites (o catálogo e cada resposta; atalho, título e texto espelham a 0196). */
export const LIMITES_DAS_RESPOSTAS_RAPIDAS = Object.freeze({
  POR_TENANT: 100,
  ATALHO_MAXIMO: 30,
  TITULO_MAXIMO: 60,
  TEXTO_MAXIMO: 1000,
});

/** Variáveis aceitas no texto: `{{nome}}`, com fallback opcional `{{nome|cliente}}`. */
export const VARIAVEIS_DA_RESPOSTA = Object.freeze([
  'nome',
  'primeiro_nome',
  'telefone',
  'atendente',
]);

/** Só o DONO cadastra, edita e apaga; a equipe do inbox usa. */
export const PAPEIS_QUE_GERENCIAM_RESPOSTAS = Object.freeze([ROLES.DONO]);

/** Mensagens públicas (a tela mostra como vêm). */
export const MENSAGENS_DAS_RESPOSTAS_RAPIDAS = Object.freeze({
  NAO_ENCONTRADA: 'Resposta rápida não encontrada',
  ATALHO_REPETIDO: 'Já existe uma resposta com este atalho',
  LIMITE_DO_CATALOGO: `Chegou a ${LIMITES_DAS_RESPOSTAS_RAPIDAS.POR_TENANT} respostas rápidas. Apague alguma que não usa mais.`,
  variavelDesconhecida: (nome) =>
    `A variável {{${nome}}} não existe. Use: ${VARIAVEIS_DA_RESPOSTA.map((v) => `{{${v}}}`).join(', ')}`,
  VARIAVEL_MAL_FORMADA:
    'Há uma variável mal escrita no texto. Use o formato {{nome}} ou {{nome|cliente}}',
});
