/**
 * @file Mascara a pergunta do cliente antes de guardá-la como sugestão de conteúdo (S2-C06, LGPD):
 * o C11 tira CPF, CNPJ, cartão, RG e senha; aqui saem também e-mail, link e números longos
 * (telefone, protocolo, CEP). Nome e endereço escritos à mão não são detectáveis: por isso o dono
 * só vê a pergunta representativa, a retenção é curta e nada liga o texto à pessoa. Função pura.
 */
import { mascararDadosSensiveis } from '#modules/nucleo/atendimento/bot/protecao/mascarar.js';

import { LIMITES_DAS_LACUNAS } from './constants.js';

export const MARCADORES_DA_LACUNA = Object.freeze({
  EMAIL: '[e-mail]',
  LINK: '[link]',
  NUMERO: '[número]',
});

const EMAIL = /[^\s@]+@[^\s@]+\.[^\s@]+/gu;
const LINK = /(?:https?:\/\/|www\.)\S+/giu;
/** Sequência de 6 ou mais dígitos, com os separadores comuns de telefone e CEP no meio. */
const NUMERO_LONGO = /\+?\d(?:[\s().-]?\d){5,}/gu;
/** As marcas que cercam a leitura de imagem e a mensagem do cliente no prompt. */
const MARCAS = /<\/?[a-z_]+>/giu;
const ESPACOS = /\s+/gu;
const RETICENCIAS = '…';

/**
 * @param {unknown} texto
 * @returns {string}  a pergunta sem dado pessoal reconhecível, em uma linha e com no máximo
 *   `LIMITES_DAS_LACUNAS.PERGUNTA` caracteres; vazia se não havia texto
 */
export function mascararPergunta(texto) {
  if (typeof texto !== 'string') {
    return '';
  }

  const mascarado = String(mascararDadosSensiveis(texto.replace(MARCAS, ' ')) ?? '')
    .replace(EMAIL, MARCADORES_DA_LACUNA.EMAIL)
    .replace(LINK, MARCADORES_DA_LACUNA.LINK)
    .replace(NUMERO_LONGO, MARCADORES_DA_LACUNA.NUMERO)
    .replace(ESPACOS, ' ')
    .trim();
  const { PERGUNTA } = LIMITES_DAS_LACUNAS;

  return mascarado.length > PERGUNTA
    ? `${mascarado.slice(0, PERGUNTA - RETICENCIAS.length).trimEnd()}${RETICENCIAS}`
    : mascarado;
}
