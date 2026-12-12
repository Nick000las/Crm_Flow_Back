/**
 * @file Com base em quê o bot respondeu (S1-D09, SEG-05): o retrato do que foi oferecido ao
 * modelo na rodada, para `rodadas_bot.fontes` (0084). Função pura.
 */
import { LIMITES_DA_RODADA } from '../constants.js';
import { LIMITES_DA_AUDITORIA } from './constants.js';

/**
 * Só ids, títulos do que é do negócio e chaves de campo. NUNCA o prompt, o texto do cliente,
 * valores da pessoa, respostas da FAQ ou valores dos dados fixos.
 *
 * @typedef {{
 *   faq: { id: string | null, titulo: string }[],
 *   dadosFixos: { id: string | null, titulo: string }[],
 *   catalogo: { id: string | null, titulo: string,
 *     preco: { centavos: number, aPartirDe: boolean } | null }[],
 *   instrucoes: boolean,
 *   camposDaPessoa: string[],
 *   mensagens: string[],
 *   imagens: string[],
 * }} FontesDaResposta
 */

/** @param {unknown} texto */
const titulo = (texto) => String(texto ?? '').slice(0, LIMITES_DA_AUDITORIA.TITULO_DA_FONTE);

/** @param {unknown} valor */
const preenchido = (valor) => valor !== null && valor !== undefined && valor !== '';

/**
 * @param {{
 *   contexto: import('../../conhecimento/contexto.service.js').ContextoDoNegocio,
 *   pessoa: import('../decisao.js').PessoaDaRodada,
 *   catalogo: { id?: string, nome: string,
 *     preco: { centavos: number, aPartirDe: boolean } | null }[],
 *   historico: { id?: string, leituraDeImagem?: boolean }[],
 * }} entrada  o mesmo que foi para `montarMensagensParaIA`
 * @returns {FontesDaResposta}
 */
export function montarFontes({ contexto, pessoa, catalogo, historico }) {
  return {
    faq: (contexto.faq ?? []).map((item) => ({
      id: item.id ?? null,
      titulo: titulo(item.pergunta),
    })),
    dadosFixos: (contexto.dadosFixos ?? []).map((dado) => ({
      id: dado.id ?? null,
      titulo: titulo(dado.rotulo),
    })),
    catalogo: (catalogo ?? []).map((item) => ({
      id: item.id ?? null,
      titulo: titulo(item.nome),
      preco: item.preco ? { centavos: item.preco.centavos, aPartirDe: item.preco.aPartirDe } : null,
    })),
    instrucoes: Boolean(contexto.instrucoes),
    camposDaPessoa: Object.entries(pessoa?.campos ?? {})
      .filter(([, valor]) => preenchido(valor))
      .map(([chave]) => chave),
    mensagens: (historico ?? [])
      .slice(-LIMITES_DA_RODADA.HISTORICO)
      .flatMap((mensagem) => (mensagem.id ? [mensagem.id] : [])),
    // Fonte `imagem` (S2-D05): as mensagens cuja leitura de imagem entrou no prompt, só os ids.
    imagens: (historico ?? [])
      .slice(-LIMITES_DA_RODADA.HISTORICO)
      .flatMap((mensagem) => (mensagem.id && mensagem.leituraDeImagem ? [mensagem.id] : [])),
  };
}
