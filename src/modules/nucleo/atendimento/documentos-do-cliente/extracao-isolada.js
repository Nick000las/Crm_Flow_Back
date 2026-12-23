/**
 * @file Extração do texto do PDF que o cliente mandou, no processo filho com prazo e teto de memória da
 * base de conhecimento (`extracao/pdf-isolado.js`), com limites menores e a falha como motivo.
 */
import { MOTIVOS_DE_ERRO } from '../conhecimento/documentos/constants.js';
import { ErroDeExtracao } from '../conhecimento/documentos/extracao/erro.js';
import { extrairPdfIsolado as extrairNoFilho } from '../conhecimento/documentos/extracao/pdf-isolado.js';
import {
  ISOLAMENTO_DA_EXTRACAO as ISOLAMENTO,
  LIMITES_DA_LEITURA_DE_DOCUMENTO as LIMITES,
  MOTIVOS_DO_DOCUMENTO,
} from './constants.js';

/**
 * @typedef {{ texto: string, paginas: number } | { motivo: string }} Extracao
 */

/** @param {unknown} erro */
function motivoDoErro(erro) {
  if (!(erro instanceof ErroDeExtracao)) {
    return MOTIVOS_DO_DOCUMENTO.FALHOU;
  }

  return erro.motivo === MOTIVOS_DE_ERRO.MUITO_GRANDE
    ? MOTIVOS_DO_DOCUMENTO.GRANDE_DEMAIS
    : erro.motivo;
}

/**
 * @param {Uint8Array} conteudo
 * @param {{ prazoMs?: number }} [opcoes]  só nos testes
 * @returns {Promise<Extracao>}
 */
export async function extrairPdfIsolado(conteudo, { prazoMs = ISOLAMENTO.PRAZO_MS } = {}) {
  try {
    const { blocos, paginas } = await extrairNoFilho(conteudo, {
      prazoMs,
      memoriaMb: ISOLAMENTO.MEMORIA_MB,
      heapMb: ISOLAMENTO.HEAP_MB,
    });

    if (paginas === null || paginas > LIMITES.PAGINAS) {
      return { motivo: MOTIVOS_DO_DOCUMENTO.GRANDE_DEMAIS };
    }

    const texto = blocos.map((bloco) => bloco.texto).join('\n');

    // Um caractere a mais que o teto, para quem lê saber que houve corte.
    return { texto: texto.slice(0, LIMITES.CARACTERES_BRUTOS + 1), paginas };
  } catch (erro) {
    return { motivo: motivoDoErro(erro) };
  }
}
