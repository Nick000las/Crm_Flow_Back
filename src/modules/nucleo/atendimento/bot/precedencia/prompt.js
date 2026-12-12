/**
 * @file As linhas da precedência no prompt (S2-AJ08): só quando houve divergência, uma linha por
 * tipo ("Fonte de autoridade para preço: catálogo." ou "As fontes divergem sobre prazo: não
 * afirme..."). Sem divergência, nenhuma linha e as mesmas mensagens (o prompt fica idêntico).
 * Funções puras.
 */
import { PAPEIS_DA_IA } from '../constants.js';
import {
  ACOES_DA_PRECEDENCIA as A,
  CABECALHO_DA_PRECEDENCIA,
  ROTULOS_DAS_FONTES,
  ROTULOS_DOS_TIPOS,
} from './constants.js';

/** @param {string} tipo */
const rotuloDoTipo = (tipo) =>
  ROTULOS_DOS_TIPOS[/** @type {keyof typeof ROTULOS_DOS_TIPOS} */ (tipo)] ?? tipo;

/** @param {string} fonte */
const rotuloDaFonte = (fonte) =>
  ROTULOS_DAS_FONTES[/** @type {keyof typeof ROTULOS_DAS_FONTES} */ (fonte)] ?? fonte;

/**
 * As linhas do prompt para a resolução da rodada. Transbordo não gera linha (a IA nem é
 * chamada). Uma linha por tipo: a de "não afirme" vence a de autoridade do mesmo tipo.
 *
 * @param {import('./precedencia.js').ResolucaoDaPrecedencia} resolucao
 * @returns {string[]}
 */
export function linhasDaPrecedencia(resolucao) {
  /** @type {Map<string, string>} */
  const porTipo = new Map();

  for (const divergencia of resolucao.divergencias) {
    if (divergencia.acao === A.PERGUNTAR) {
      porTipo.set(
        divergencia.tipo,
        `- As fontes divergem sobre ${rotuloDoTipo(divergencia.tipo)}: não afirme; pergunte o que o cliente precisa ou decida "transbordar".`,
      );
    }
  }

  for (const [tipo, fonte] of Object.entries(resolucao.vencedoras)) {
    if (!porTipo.has(tipo)) {
      porTipo.set(
        tipo,
        `- Fonte de autoridade para ${rotuloDoTipo(tipo)}: ${rotuloDaFonte(fonte)}.`,
      );
    }
  }

  return porTipo.size === 0 ? [] : [CABECALHO_DA_PRECEDENCIA, ...porTipo.values()];
}

/**
 * Acrescenta as linhas à mensagem de sistema (a primeira), antes das regras de segurança do C11
 * (que a blindagem põe no fim). Sem linha: as MESMAS mensagens (mesma referência).
 *
 * @template {{ role: string, content: string }} Msg
 * @param {Msg[]} mensagens
 * @param {string[]} linhas
 * @returns {Msg[]}
 */
export function comPrecedencia(mensagens, linhas) {
  if (!Array.isArray(linhas) || linhas.length === 0) {
    return mensagens;
  }

  const bloco = linhas.join('\n');

  return mensagens.map((mensagem, indice) =>
    indice === 0 && mensagem.role === PAPEIS_DA_IA.SISTEMA
      ? { ...mensagem, content: `${mensagem.content}\n\n${bloco}` }
      : mensagem,
  );
}
