/**
 * @file Mapeamento do template do banco para o corpo do `POST /{waba_id}/message_templates` da
 * Meta (S1-F01, C10): função pura, sem rede.
 */
import {
  BOTAO_NA_META,
  CATEGORIA_NA_META,
  CATEGORIAS_DO_TEMPLATE,
  TIPOS_DE_BOTAO,
} from './constants.js';
import { posicoesDasVariaveis } from './validacao.js';

/** @typedef {import('./validacao.js').DadosDoTemplate} DadosDoTemplate */

const SUFIXO_DE_URL_DINAMICA = '{{1}}';

/**
 * Exemplos do corpo na ordem das posições (`body_text: [[ex1, ex2]]`).
 *
 * @param {DadosDoTemplate} dados
 */
function exemplosDoCorpo({ corpo, variaveis }) {
  const posicoes = [...new Set(posicoesDasVariaveis(corpo))].toSorted((a, b) => a - b);

  if (posicoes.length === 0) {
    return undefined;
  }

  const porPosicao = new Map(variaveis.map((variavel) => [variavel.posicao, variavel.exemplo]));

  return { body_text: [posicoes.map((posicao) => porPosicao.get(posicao))] };
}

/**
 * @param {import('./validacao.js').BotaoDoTemplate} botao
 */
function botaoDaMeta(botao) {
  const { type } = BOTAO_NA_META[botao.tipo];

  if (botao.tipo === TIPOS_DE_BOTAO.URL) {
    const dinamica = (botao.url ?? '').endsWith(SUFIXO_DE_URL_DINAMICA);

    return {
      type,
      text: botao.texto,
      url: botao.url,
      ...(dinamica ? { example: [botao.exemplo] } : {}),
    };
  }

  if (botao.tipo === TIPOS_DE_BOTAO.TELEFONE) {
    return { type, text: botao.texto, phone_number: botao.telefone };
  }

  return { type, text: botao.texto };
}

/**
 * Corpo da criação do template na Meta. Variáveis posicionais (`{{1}}`, D-C10-2), com os exemplos
 * que a Meta exige; nunca dado de cliente. Parte do que `validarParaEnvio` já aprovou.
 *
 * @param {DadosDoTemplate} dados
 */
export function montarPayloadDaMeta(dados) {
  return { name: dados.nome, language: dados.idioma, ...componentesDaMeta(dados) };
}

/**
 * `category` e `components`: o que a edição de um template recusado (`POST /{template_id}`) também
 * aceita; nome e idioma não mudam depois de criado.
 *
 * @param {DadosDoTemplate} dados
 */
export function componentesDaMeta(dados) {
  const exemplo = exemplosDoCorpo(dados);
  const components = [
    ...(dados.cabecalho ? [{ type: 'HEADER', format: 'TEXT', text: dados.cabecalho }] : []),
    { type: 'BODY', text: dados.corpo, ...(exemplo ? { example: exemplo } : {}) },
    ...(dados.rodape ? [{ type: 'FOOTER', text: dados.rodape }] : []),
    ...(dados.botoes.length > 0
      ? [{ type: 'BUTTONS', buttons: dados.botoes.map(botaoDaMeta) }]
      : []),
  ];

  return {
    category:
      CATEGORIA_NA_META[dados.categoria] ?? CATEGORIA_NA_META[CATEGORIAS_DO_TEMPLATE.UTILITY],
    components,
  };
}
