/**
 * @file Limites do contexto do negócio (C11) e validação na gravação: 400 com o campo.
 */
import { Buffer } from 'node:buffer';

import { erroDeValidacao } from '#core/errors/app-error.js';

import { LIMITES_DO_CONTEXTO } from './constants.js';

/**
 * @param {string} campo
 * @param {unknown} valor
 * @param {number} maximo
 * @param {{ obrigatorio?: boolean }} [opcoes]
 */
function validarTexto(campo, valor, maximo, { obrigatorio = true } = {}) {
  const texto = typeof valor === 'string' ? valor.trim() : '';

  if (obrigatorio && texto.length === 0) {
    throw erroDeValidacao(campo, `Informe ${campo}.`);
  }

  if (typeof valor === 'string' && valor.length > maximo) {
    throw erroDeValidacao(campo, `${campo} aceita até ${maximo} caracteres.`);
  }
}

/**
 * @param {string} campo
 * @param {number} quantidade  total depois da gravação
 * @param {number} maximo
 */
function validarQuantidade(campo, quantidade, maximo) {
  if (quantidade > maximo) {
    throw erroDeValidacao(campo, `Limite de ${maximo} itens atingido em ${campo}.`);
  }
}

/** @param {{ pergunta: unknown, resposta: unknown }} item */
export function validarItemDaFaq({ pergunta, resposta }) {
  validarTexto('pergunta', pergunta, LIMITES_DO_CONTEXTO.FAQ_PERGUNTA);
  validarTexto('resposta', resposta, LIMITES_DO_CONTEXTO.FAQ_RESPOSTA);
}

/** @param {number} ativasDepoisDeGravar */
export function validarQuantidadeDaFaq(ativasDepoisDeGravar) {
  validarQuantidade('faq', ativasDepoisDeGravar, LIMITES_DO_CONTEXTO.FAQ_ITENS);
}

/** @param {{ rotulo: unknown, valor: unknown }} item */
export function validarDadoFixo({ rotulo, valor }) {
  validarTexto('rotulo', rotulo, LIMITES_DO_CONTEXTO.DADOS_FIXOS_ROTULO);
  validarTexto('valor', valor, LIMITES_DO_CONTEXTO.DADOS_FIXOS_VALOR);
}

/** @param {number} depoisDeGravar */
export function validarQuantidadeDeDadosFixos(depoisDeGravar) {
  validarQuantidade('dadosFixos', depoisDeGravar, LIMITES_DO_CONTEXTO.DADOS_FIXOS_ITENS);
}

/**
 * Tag HTML ou comentário: `<p>`, `</b>`, `<!-- x -->`. O bot lê as instruções como texto puro;
 * "menor que" solto (ex.: "menor que 10") passa.
 */
const PADRAO_DE_HTML = /<\/?[a-zA-Z][^>]*>|<!--/;

/**
 * Instruções do dono (CFG-04): texto puro, até o máximo, vazio permitido (apaga as instruções).
 *
 * @param {unknown} instrucoes
 */
export function validarInstrucoes(instrucoes) {
  validarTexto('instrucoes', instrucoes, LIMITES_DO_CONTEXTO.INSTRUCOES, { obrigatorio: false });

  if (typeof instrucoes === 'string' && PADRAO_DE_HTML.test(instrucoes)) {
    throw erroDeValidacao('instrucoes', 'Instruções aceitam só texto, sem HTML.');
  }
}

/** @param {unknown} nome */
export function validarNomeDoAssistente(nome) {
  validarTexto('nomeAssistente', nome, LIMITES_DO_CONTEXTO.NOME_DO_ASSISTENTE);
}

/** @param {number} noAno  feriados cadastrados depois da gravação */
export function validarQuantidadeDeFeriados(noAno) {
  validarQuantidade('feriados', noAno, LIMITES_DO_CONTEXTO.FERIADOS_ITENS);
}

/**
 * Tamanho do contexto inteiro em JSON (UTF-8). Quem grava monta o contexto como ficaria e
 * chama isto: acima do teto, a gravação é recusada.
 *
 * @param {unknown} contexto
 */
export function validarTamanhoDoContexto(contexto) {
  const bytes = Buffer.byteLength(JSON.stringify(contexto), 'utf8');

  if (bytes > LIMITES_DO_CONTEXTO.CONTEXTO_BYTES) {
    throw erroDeValidacao(
      'contexto',
      `O conteúdo do bot passa de ${LIMITES_DO_CONTEXTO.CONTEXTO_KB} KB. Reduza o texto.`,
    );
  }
}
