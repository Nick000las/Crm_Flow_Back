/**
 * @file Porta da extração: escolhe o extrator pelo tipo detectado, limpa o texto e aplica os
 * limites de conteúdo (vazio e caracteres demais).
 */
import { LIMITES_DOS_DOCUMENTOS, MOTIVOS_DE_ERRO } from '../constants.js';
import { extrairDocx } from './docx.js';
import { ErroDeExtracao } from './erro.js';
import { extrairPdf } from './pdf.js';
import { decodificarTexto, limparTexto } from './texto.js';

export { ErroDeExtracao } from './erro.js';

/**
 * @typedef {{ texto: string, pagina: number | null }} BlocoDeTexto
 * @typedef {{ blocos: BlocoDeTexto[], paginas: number | null, caracteres: number }} TextoExtraido
 */

/**
 * @param {'pdf' | 'docx' | 'txt'} tipo
 * @param {Buffer} conteudo
 * @returns {Promise<{ blocos: BlocoDeTexto[], paginas: number | null }>}
 */
async function extrairPorTipo(tipo, conteudo) {
  if (tipo === 'pdf') {
    return extrairPdf(conteudo);
  }

  if (tipo === 'docx') {
    return { blocos: extrairDocx(conteudo), paginas: null };
  }

  return { blocos: [{ texto: decodificarTexto(conteudo), pagina: null }], paginas: null };
}

/**
 * Extrai o texto. Lança `ErroDeExtracao` (definitivo) para corrompido, protegido por senha,
 * sem texto e grande demais; nunca loga o conteúdo.
 *
 * @param {{ tipo: 'pdf' | 'docx' | 'txt', conteudo: Buffer }} documento
 * @returns {Promise<TextoExtraido>}
 */
export async function extrairTexto({ tipo, conteudo }) {
  const { blocos, paginas } = await extrairPorTipo(tipo, conteudo);
  const limpos = blocos
    .map((bloco) => ({ ...bloco, texto: limparTexto(bloco.texto) }))
    .filter(({ texto }) => texto.trim().length > 0);
  const caracteres = limpos.reduce((total, { texto }) => total + texto.length, 0);

  if (caracteres === 0) {
    throw new ErroDeExtracao(MOTIVOS_DE_ERRO.SEM_TEXTO);
  }

  if (caracteres > LIMITES_DOS_DOCUMENTOS.CARACTERES_MAXIMOS) {
    throw new ErroDeExtracao(MOTIVOS_DE_ERRO.MUITO_GRANDE);
  }

  return { blocos: limpos, paginas, caracteres };
}
