/**
 * @file Texto de um DOCX: lê `word/document.xml` pelo leitor de ZIP e devolve um parágrafo por
 * `<w:p>`, com tabulações e quebras de linha.
 */
import { MOTIVOS_DE_ERRO } from '../constants.js';
import { PREFIXO_HEXADECIMAL } from './constants.js';
import { ErroDeExtracao } from './erro.js';
import { lerEntrada } from './zip.js';

const PARTE_DO_TEXTO = 'word/document.xml';
const FIM_DO_PARAGRAFO = /<\/w:p>/;
/** Texto (`<w:t>`), tabulação no texto (`<w:tab/>`, sem atributos) e quebras (`<w:br>`, `<w:cr/>`). */
const PECAS = /<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:tab\/>|<w:br\b[^>]*\/>|<w:cr\/>/g;
const ENTIDADES = Object.freeze({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" });
const BASE_HEXADECIMAL = 16;
const BASE_DECIMAL = 10;
const MAIOR_CODIGO = 0x10ffff;

/** @param {string} texto */
function decodificarEntidades(texto) {
  return texto.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (inteira, nome) => {
    if (nome[0] !== '#') {
      return ENTIDADES[/** @type {keyof typeof ENTIDADES} */ (nome)] ?? inteira;
    }

    const hexadecimal = nome[1] === 'x' || nome[1] === 'X';
    const codigo = Number.parseInt(
      nome.slice(hexadecimal ? PREFIXO_HEXADECIMAL : 1),
      hexadecimal ? BASE_HEXADECIMAL : BASE_DECIMAL,
    );

    return codigo > 0 && codigo <= MAIOR_CODIGO ? String.fromCodePoint(codigo) : '';
  });
}

/** @param {string} xml  um parágrafo */
function textoDoParagrafo(xml) {
  let texto = '';

  for (const [peca, conteudo] of xml.matchAll(PECAS)) {
    if (conteudo !== undefined) {
      texto += decodificarEntidades(conteudo);
    } else {
      texto += peca.startsWith('<w:tab') ? '\t' : '\n';
    }
  }

  return texto;
}

/**
 * @param {Buffer} conteudo
 * @returns {{ texto: string, pagina: null }[]}  um bloco por parágrafo com texto
 */
export function extrairDocx(conteudo) {
  const parte = lerEntrada(conteudo, PARTE_DO_TEXTO);

  if (!parte) {
    throw new ErroDeExtracao(MOTIVOS_DE_ERRO.ARQUIVO_CORROMPIDO);
  }

  return parte
    .toString('utf8')
    .split(FIM_DO_PARAGRAFO)
    .map((xml) => ({ texto: textoDoParagrafo(xml), pagina: null }))
    .filter(({ texto }) => texto.trim().length > 0);
}
