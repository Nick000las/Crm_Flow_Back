/**
 * @file Constantes do simulador de conversa (S1-G06, TST-01): rota, limites da entrada e limite
 * de taxa por empresa.
 */
import { LIMITES_DA_RODADA } from '../constants.js';

export const URL_DO_SIMULADOR = '/atendimento/simulador';

/** Limites do corpo. Os de histórico e catálogo acompanham o que o orquestrador usa. */
export const LIMITES_DO_SIMULADOR = Object.freeze({
  MENSAGENS: LIMITES_DA_RODADA.HISTORICO,
  /** Mensagem do cliente. */
  TEXTO_DO_CLIENTE: LIMITES_DA_RODADA.CARACTERES_POR_MENSAGEM,
  /** Mensagem da empresa: cabe a maior resposta do bot, devolvida no histórico. */
  TEXTO_DA_EMPRESA: LIMITES_DA_RODADA.RESPOSTA_MAX,
  CAMPOS_DA_PESSOA: 30,
  NOME_DO_CAMPO: 60,
  VALOR_DO_CAMPO: 500,
  ITENS_DO_CATALOGO: LIMITES_DA_RODADA.CATALOGO,
  NOME_DO_ITEM: 120,
  DESCRICAO_DO_ITEM: 500,
  /** Tags do dublê (S1-B09): as que vão ao modelo. */
  TAGS: 50,
  ROTULO_DA_TAG: 60,
  CORPO_EM_BYTES: 262_144,
});

/**
 * Limite de taxa por empresa, em janelas fixas (cada chamada gasta IA). A ordem importa: quem
 * estoura a janela curta não consome a longa.
 */
export const TAXAS_DO_SIMULADOR = Object.freeze([
  Object.freeze({ nome: 'minuto', maximo: 10, janelaMs: 60_000 }),
  Object.freeze({ nome: 'dia', maximo: 200, janelaMs: 86_400_000 }),
]);

export const PREFIXO_DA_TAXA_DO_SIMULADOR = 'atendimento:simulador:';
