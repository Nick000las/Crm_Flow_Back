/**
 * @file Lógica pura da leitura do PDF do cliente (S3-F04): limpeza, mascaramento (C11), trecho para o
 * bot, nota para o atendente e o texto do cliente sem o documento. Sem banco e sem rede.
 */
import { DELIMITADOR_DO_CLIENTE } from '#modules/nucleo/atendimento/bot/protecao/constants.js';
import { mascararDadosSensiveis } from '#modules/nucleo/atendimento/bot/protecao/mascarar.js';

import { TIPOS_DA_IMAGEM } from '../imagens/constants.js';
import { mascararDadosDoPagamento } from '../imagens/leitura.js';
import { LIMITES_DA_LEITURA_DE_DOCUMENTO as LIMITES, MARCAS_DO_DOCUMENTO } from './constants.js';

/** Qualquer coisa parecida com as marcas do sistema dentro do PDF é trocada. */
const MARCAS_FALSAS =
  /<\s*\/?\s*mensagem_do_cliente\s*>|\[\s*(?:fim da leitura|leitura autom[aá]tica)[^\]\n]*\]?/giu;
const CORTADO = '… (texto cortado)';

/**
 * O texto do PDF pronto para gravar: sem marca falsa, mascarado (CPF, CNPJ, cartão, RG, senha, chave
 * Pix, telefone, e-mail e números longos) e só então cortado, para o corte não deixar meio documento.
 *
 * @param {string} bruto
 * @param {number} [limite]
 */
export function limparTextoDoDocumento(bruto, limite = LIMITES.CARACTERES) {
  const enxuto = bruto
    .slice(0, LIMITES.CARACTERES_BRUTOS)
    .replace(/[^\S\n]+/gu, ' ')
    .replace(/ ?\n ?/gu, '\n')
    .replace(/\n{2,}/gu, '\n')
    .trim();
  const limpo = mascararDadosDoPagamento(
    /** @type {string} */ (
      mascararDadosSensiveis(
        enxuto.replaceAll(MARCAS_FALSAS, DELIMITADOR_DO_CLIENTE.NEUTRALIZADO),
      ) ?? ''
    ),
  );
  const cortado = limpo.length > limite || bruto.length > LIMITES.CARACTERES_BRUTOS;

  return cortado ? `${limpo.slice(0, limite - CORTADO.length).trimEnd()}${CORTADO}` : limpo;
}

/** @param {number} paginas */
const contarPaginas = (paginas) => (paginas === 1 ? '1 página' : `${paginas} páginas`);

/**
 * A leitura pronta para `leituras_de_imagem`. Sem texto útil: `null`.
 *
 * @param {{ texto: string, paginas: number }} documento
 * @returns {{ tipo: string, nota: string, textoDoBot: string } | null}
 */
export function lerDocumento({ texto, paginas }) {
  const limpo = limparTextoDoDocumento(texto);

  if (!limpo) {
    return null;
  }

  const trecho = limpo.replaceAll('\n', ' ');
  const comeco =
    trecho.length > LIMITES.TRECHO_DA_NOTA
      ? `${trecho.slice(0, LIMITES.TRECHO_DA_NOTA).trimEnd()}…`
      : trecho;

  return {
    tipo: TIPOS_DA_IMAGEM.DOCUMENTO,
    nota: `PDF de ${contarPaginas(paginas)}: ${comeco}`,
    textoDoBot: [
      MARCAS_DO_DOCUMENTO.ABRE,
      contarPaginas(paginas),
      limpo,
      MARCAS_DO_DOCUMENTO.FECHA,
    ].join('\n'),
  };
}

/**
 * O que o cliente escreveu, sem o texto do PDF: é por aqui que passam as regras que reagem a palavras
 * (transbordo, irritação, assunto bloqueado, busca na base, lacuna). Um contrato que cita "processo"
 * ou "cancelamento" não é o cliente pedindo isso.
 *
 * @param {string | null | undefined} texto
 * @returns {string | null}
 */
export function semLeituraDeDocumento(texto) {
  if (typeof texto !== 'string') {
    return null;
  }

  const inicio = texto.indexOf(MARCAS_DO_DOCUMENTO.ABRE);

  if (inicio < 0) {
    return texto;
  }

  const fim = texto.indexOf(MARCAS_DO_DOCUMENTO.FECHA, inicio);
  const depois = fim < 0 ? '' : texto.slice(fim + MARCAS_DO_DOCUMENTO.FECHA.length);

  return `${texto.slice(0, inicio)}${depois}`.trim() || null;
}
