/**
 * @file Texto de um PDF, página a página, pelo `unpdf` (pdf.js sem worker nem canvas), com teto
 * de páginas e tradução das falhas (senha, corrompido) para motivos estáveis.
 */
import { getDocumentProxy } from 'unpdf';

import { LIMITES_DOS_DOCUMENTOS, MOTIVOS_DE_ERRO } from '../constants.js';
import { ErroDeExtracao } from './erro.js';

/** pdf.js sem `eval`, sem fontes do sistema e sem log no console (o log poderia citar o texto). */
const OPCOES_DO_PDF = Object.freeze({
  verbosity: 0,
  isEvalSupported: false,
  disableFontFace: true,
  useSystemFonts: false,
});

/** @param {unknown} erro */
function motivoDoErro(erro) {
  const nome = /** @type {{ name?: string }} */ (erro)?.name;

  return nome === 'PasswordException'
    ? MOTIVOS_DE_ERRO.PROTEGIDO_POR_SENHA
    : MOTIVOS_DE_ERRO.ARQUIVO_CORROMPIDO;
}

/**
 * @param {import('unpdf/pdfjs').PDFPageProxy} pagina
 */
async function textoDaPagina(pagina) {
  const { items } = await pagina.getTextContent();

  return items
    .map((item) => ('str' in item ? `${item.str}${item.hasEOL ? '\n' : ''}` : ''))
    .join('');
}

/**
 * Um bloco por página com texto. O pdf.js roda no mesmo processo: entre as páginas o laço
 * devolve o controle ao event loop (cada página é uma promessa), o que mantém viva a trava do
 * job.
 *
 * @param {Uint8Array} conteudo
 * @returns {Promise<{ blocos: { texto: string, pagina: number }[], paginas: number }>}
 */
export async function extrairPdf(conteudo) {
  let documento;

  try {
    // Cópia: o pdf.js toma posse do buffer recebido.
    documento = await getDocumentProxy(new Uint8Array(conteudo), { ...OPCOES_DO_PDF });
  } catch (erro) {
    throw new ErroDeExtracao(motivoDoErro(erro), erro);
  }

  try {
    if (documento.numPages > LIMITES_DOS_DOCUMENTOS.PAGINAS_MAXIMAS) {
      throw new ErroDeExtracao(MOTIVOS_DE_ERRO.MUITO_GRANDE);
    }

    const blocos = [];

    for (let numero = 1; numero <= documento.numPages; numero += 1) {
      const texto = await textoDaPagina(await documento.getPage(numero));

      if (texto.trim()) {
        blocos.push({ texto, pagina: numero });
      }
    }

    return { blocos, paginas: documento.numPages };
  } catch (erro) {
    throw erro instanceof ErroDeExtracao ? erro : new ErroDeExtracao(motivoDoErro(erro), erro);
  } finally {
    await documento.cleanup().catch(() => {});
  }
}
