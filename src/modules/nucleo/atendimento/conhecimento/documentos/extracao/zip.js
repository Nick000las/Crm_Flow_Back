/**
 * @file Leitor mínimo de ZIP (diretório central + `inflateRaw` do Node) para abrir o DOCX sem
 * dependência nova, com teto de descompressão por parte (contra ZIP-bomba).
 */
import { Buffer } from 'node:buffer';
import { inflateRawSync } from 'node:zlib';

import { LIMITES_DOS_DOCUMENTOS, MOTIVOS_DE_ERRO } from '../constants.js';
import { CAMPOS_DO_ZIP } from './constants.js';
import { ErroDeExtracao } from './erro.js';

/**
 * Só o necessário para ler uma parte de um DOCX: acha o fim do diretório central, percorre as
 * entradas e descomprime a pedida (método 0, guardado, ou 8, deflate). ZIP64, ZIP cifrado e
 * outros métodos não são suportados: o cifrado vira `protegido_por_senha`; o resto,
 * `arquivo_corrompido`.
 */

const ASSINATURA_FIM = 0x06054b50;
const ASSINATURA_CENTRAL = 0x02014b50;
const ASSINATURA_LOCAL = 0x04034b50;
const TAMANHO_FIM = 22;
const COMENTARIO_MAXIMO = 0xffff;
const CABECALHO_CENTRAL = 46;
const CABECALHO_LOCAL = 30;
const BIT_CIFRADO = 1;
const METODO_GUARDADO = 0;
const METODO_DEFLATE = 8;

const corrompido = (/** @type {unknown} */ causa) =>
  new ErroDeExtracao(MOTIVOS_DE_ERRO.ARQUIVO_CORROMPIDO, causa);

/** @param {Buffer} zip */
function acharFimDoDiretorio(zip) {
  const menor = Math.max(0, zip.length - TAMANHO_FIM - COMENTARIO_MAXIMO);

  for (let posicao = zip.length - TAMANHO_FIM; posicao >= menor; posicao -= 1) {
    if (zip.readUInt32LE(posicao) === ASSINATURA_FIM) {
      return posicao;
    }
  }

  throw corrompido();
}

/**
 * @typedef {{ nome: string, cifrado: boolean, metodo: number, comprimido: number,
 *   descomprimido: number, local: number }} EntradaDoZip
 */

/**
 * As entradas do diretório central.
 *
 * @param {Buffer} zip
 * @returns {EntradaDoZip[]}
 */
export function listarEntradas(zip) {
  try {
    const fim = acharFimDoDiretorio(zip);
    const total = zip.readUInt16LE(fim + CAMPOS_DO_ZIP.FIM_TOTAL);
    let posicao = zip.readUInt32LE(fim + CAMPOS_DO_ZIP.FIM_INICIO);
    /** @type {EntradaDoZip[]} */
    const entradas = [];

    for (let indice = 0; indice < total; indice += 1) {
      if (zip.readUInt32LE(posicao) !== ASSINATURA_CENTRAL) {
        throw corrompido();
      }

      const tamanhoDoNome = zip.readUInt16LE(posicao + CAMPOS_DO_ZIP.CENTRAL_NOME);
      const extra = zip.readUInt16LE(posicao + CAMPOS_DO_ZIP.CENTRAL_EXTRA);
      const comentario = zip.readUInt16LE(posicao + CAMPOS_DO_ZIP.CENTRAL_COMENTARIO);

      entradas.push({
        nome: zip.toString(
          'utf8',
          posicao + CABECALHO_CENTRAL,
          posicao + CABECALHO_CENTRAL + tamanhoDoNome,
        ),
        cifrado:
          (zip.readUInt16LE(posicao + CAMPOS_DO_ZIP.CENTRAL_FLAGS) & BIT_CIFRADO) === BIT_CIFRADO,
        metodo: zip.readUInt16LE(posicao + CAMPOS_DO_ZIP.CENTRAL_METODO),
        comprimido: zip.readUInt32LE(posicao + CAMPOS_DO_ZIP.CENTRAL_COMPRIMIDO),
        descomprimido: zip.readUInt32LE(posicao + CAMPOS_DO_ZIP.CENTRAL_DESCOMPRIMIDO),
        local: zip.readUInt32LE(posicao + CAMPOS_DO_ZIP.CENTRAL_LOCAL),
      });

      posicao += CABECALHO_CENTRAL + tamanhoDoNome + extra + comentario;
    }

    return entradas;
  } catch (erro) {
    if (erro instanceof ErroDeExtracao) {
      throw erro;
    }

    // Leitura fora do buffer: ZIP truncado.
    throw corrompido(erro);
  }
}

/**
 * Os bytes descomprimidos de uma entrada; `null` se ela não existe.
 *
 * @param {Buffer} zip
 * @param {string} nome
 * @returns {Buffer | null}
 */
export function lerEntrada(zip, nome) {
  const entrada = listarEntradas(zip).find((item) => item.nome === nome);

  if (!entrada) {
    return null;
  }

  if (entrada.cifrado) {
    throw new ErroDeExtracao(MOTIVOS_DE_ERRO.PROTEGIDO_POR_SENHA);
  }

  if (entrada.descomprimido > LIMITES_DOS_DOCUMENTOS.DESCOMPRIMIDO_MAXIMO_BYTES) {
    throw new ErroDeExtracao(MOTIVOS_DE_ERRO.MUITO_GRANDE);
  }

  let dados;

  try {
    if (zip.readUInt32LE(entrada.local) !== ASSINATURA_LOCAL) {
      throw corrompido();
    }

    const inicio =
      entrada.local +
      CABECALHO_LOCAL +
      zip.readUInt16LE(entrada.local + CAMPOS_DO_ZIP.LOCAL_NOME) +
      zip.readUInt16LE(entrada.local + CAMPOS_DO_ZIP.LOCAL_EXTRA);

    dados = zip.subarray(inicio, inicio + entrada.comprimido);
  } catch (erro) {
    throw erro instanceof ErroDeExtracao ? erro : corrompido(erro);
  }

  if (entrada.metodo === METODO_GUARDADO) {
    return Buffer.from(dados);
  }

  if (entrada.metodo !== METODO_DEFLATE) {
    throw corrompido();
  }

  try {
    return inflateRawSync(dados, {
      maxOutputLength: LIMITES_DOS_DOCUMENTOS.DESCOMPRIMIDO_MAXIMO_BYTES,
    });
  } catch (erro) {
    const codigo = /** @type {{ code?: string }} */ (erro)?.code;

    if (codigo === 'ERR_BUFFER_TOO_LARGE') {
      throw new ErroDeExtracao(MOTIVOS_DE_ERRO.MUITO_GRANDE, erro);
    }

    throw corrompido(erro);
  }
}
