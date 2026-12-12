/**
 * @file Varredura do documento enviado: tipo detectado pelo conteúdo (não pela extensão nem pelo
 * MIME do navegador), extensão coerente, recusa de .doc/DOCX protegido e nome saneado.
 */
import { Buffer } from 'node:buffer';

import { erroDeArquivoRecusado } from '#core/armazenamento/tipos.js';

import {
  LIMITES_DOS_DOCUMENTOS,
  MENSAGENS_DOS_DOCUMENTOS,
  TIPOS_DE_DOCUMENTO,
} from './constants.js';
import { PROIBIDOS_NO_NOME } from './extracao/constants.js';
import { ErroDeExtracao } from './extracao/erro.js';
import { decodificarTexto, removido } from './extracao/texto.js';
import { listarEntradas } from './extracao/zip.js';

/**
 * O arquivo é não confiável. A ordem: PDF (`%PDF-`), contêiner OLE (`.doc` antigo ou Office
 * cifrado com senha: recusado), ZIP com `word/document.xml` (DOCX) e, por fim, texto (sem
 * byte nulo e quase sem caractere de controle). TXT em UTF-16 é convertido para UTF-8 antes de
 * guardar. Antivírus está fora do escopo (ver o doc da base de conhecimento).
 */

const PDF = Buffer.from('%PDF-', 'latin1');
const OLE = Buffer.from('d0cf11e0a1b11ae1', 'hex');
const ZIP = Buffer.from('504b0304', 'hex');
const PARTE_DO_DOCX = 'word/document.xml';
const BOMS_UTF16 = [Buffer.from('fffe', 'hex'), Buffer.from('feff', 'hex')];
/** Mais de 1% de bytes de controle (fora tabulação e quebras): binário, não texto. */
const PROPORCAO_MAXIMA_DE_CONTROLE = 0.01;
const TAB = 0x09;
const RETORNO = 0x0d;
const ESPACO = 0x20;
const NOME_PADRAO = 'documento';

const MOTIVOS = Object.freeze({
  TIPO: 'tipo_nao_aceito',
  EXTENSAO: 'extensao_nao_bate',
  PROTEGIDO: 'protegido_por_senha',
});

/** @param {Buffer} conteudo */
function ehDocx(conteudo) {
  try {
    return listarEntradas(conteudo).some((entrada) => entrada.nome === PARTE_DO_DOCX);
  } catch (erro) {
    if (erro instanceof ErroDeExtracao) {
      return false;
    }

    throw erro;
  }
}

/** @param {Buffer} conteudo */
function ehTexto(conteudo) {
  let controles = 0;

  for (const byte of conteudo) {
    if (byte === 0) {
      return false;
    }

    if (byte < ESPACO && (byte < TAB || byte > RETORNO)) {
      controles += 1;
    }
  }

  return controles / conteudo.length <= PROPORCAO_MAXIMA_DE_CONTROLE;
}

/** @param {string} caractere */
const proibido = (caractere) =>
  PROIBIDOS_NO_NOME.includes(caractere) ||
  removido(/** @type {number} */ (caractere.codePointAt(0))) ||
  caractere === '\n' ||
  caractere === '\t';

const recusarTipo = () =>
  erroDeArquivoRecusado('arquivo', MOTIVOS.TIPO, MENSAGENS_DOS_DOCUMENTOS.TIPO_NAO_ACEITO);

/**
 * Tipo pelo conteúdo e os bytes a guardar (iguais aos recebidos, salvo TXT em UTF-16, que vira
 * UTF-8). Lança 400 para tipo não aceito e para documento protegido.
 *
 * @param {Buffer} conteudo
 * @returns {{ tipo: 'pdf' | 'docx' | 'txt', bytes: Buffer }}
 */
export function detectarTipo(conteudo) {
  if (conteudo.subarray(0, PDF.length).equals(PDF)) {
    return { tipo: 'pdf', bytes: conteudo };
  }

  if (conteudo.subarray(0, OLE.length).equals(OLE)) {
    throw erroDeArquivoRecusado('arquivo', MOTIVOS.PROTEGIDO, MENSAGENS_DOS_DOCUMENTOS.PROTEGIDO);
  }

  if (conteudo.subarray(0, ZIP.length).equals(ZIP)) {
    if (ehDocx(conteudo)) {
      return { tipo: 'docx', bytes: conteudo };
    }

    throw recusarTipo();
  }

  if (BOMS_UTF16.some((bom) => conteudo.subarray(0, bom.length).equals(bom))) {
    return { tipo: 'txt', bytes: Buffer.from(decodificarTexto(conteudo), 'utf8') };
  }

  if (ehTexto(conteudo)) {
    return { tipo: 'txt', bytes: conteudo };
  }

  throw recusarTipo();
}

/**
 * Nome para exibir: só o nome (sem caminho), NFC, sem controle nem caractere proibido em nome
 * de arquivo, espaços colapsados, até 200 caracteres, com a extensão do tipo detectado. Nome
 * com outra extensão de documento conhecida é recusado (400): a extensão não bate.
 *
 * @param {unknown} original
 * @param {'pdf' | 'docx' | 'txt'} tipo
 */
export function sanearNome(original, tipo) {
  const { extensao } = TIPOS_DE_DOCUMENTO[tipo];
  const base =
    String(original ?? '')
      .split(/[/\\]/)
      .pop() ?? '';
  const limpo = base
    .normalize('NFC')
    .replace(/./gsu, (caractere) => (proibido(caractere) ? '' : caractere))
    .replace(/\s+/g, ' ')
    .replace(/^[\s.]+|[\s.]+$/g, '');
  const ponto = limpo.lastIndexOf('.');
  const extensaoDoNome = ponto > 0 ? limpo.slice(ponto + 1).toLowerCase() : '';
  const conhecida = Object.values(TIPOS_DE_DOCUMENTO).some(
    (item) => item.extensao === extensaoDoNome,
  );

  if (conhecida && extensaoDoNome !== extensao) {
    throw erroDeArquivoRecusado(
      'arquivo',
      MOTIVOS.EXTENSAO,
      MENSAGENS_DOS_DOCUMENTOS.EXTENSAO_NAO_BATE,
    );
  }

  const radical = (conhecida ? limpo.slice(0, ponto) : limpo).trim() || NOME_PADRAO;
  const sufixo = `.${extensao}`;

  return `${radical.slice(0, LIMITES_DOS_DOCUMENTOS.NOME_MAXIMO - sufixo.length).trim()}${sufixo}`;
}
