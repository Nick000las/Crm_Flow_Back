/**
 * @file O que o cliente escreveu diz sobre um lembrete (M8.2): tempo, canal, ligar ou desligar,
 * nomes e o número de uma opção. Funções puras sobre texto já normalizado
 * (`#core/assistente/conversa.js`). Na dúvida devolvem "não disse", e o assistente pergunta.
 */
import { normalizar } from '#core/assistente/conversa.js';

import { CANAIS_LEMBRETE, LEITURA_DE_CITACAO } from '../constants.js';

const {
  MINUTOS_DA_UNIDADE,
  NUMEROS,
  ORDINAIS,
  PALAVRAS_VAZIAS,
  PALAVRAS_GENERICAS,
  PREFIXO_MIN,
  SUFIXO_SOLTO,
} = LEITURA_DE_CITACAO;

const PADRAO_TEMPO = new RegExp(
  `(?<![\\p{L}\\p{N}])(\\d+|${Object.keys(NUMEROS).join('|')})\\s*(min|h|dia)(?:uto|r|ora)?s?(?![\\p{L}\\p{N}])`,
  'gu',
);
const PADRAO_VESPERA = /\bvespera\b|\bdia (?:antes|anterior)\b/u;
const PADRAO_HORA_ANTES = /(?<!quarto de )\bhora antes\b/u;
const PADRAO_E_MEIA = /^ e meia\b/u;

/**
 * Os tempos escritos no texto. `duracao`: parece o tamanho de algo ("reunião de 2 horas"), e não
 * quanto tempo antes.
 *
 * @param {string} texto
 */
function temposEm(texto) {
  const escritos = [...texto.matchAll(PADRAO_TEMPO)];

  if (escritos.length === 0) {
    if (PADRAO_VESPERA.test(texto)) {
      return [{ minutos: MINUTOS_DA_UNIDADE.dia, duracao: false }];
    }

    return PADRAO_HORA_ANTES.test(texto)
      ? [{ minutos: MINUTOS_DA_UNIDADE.h, duracao: false }]
      : [];
  }

  return escritos.flatMap(({ index, ...grupos }) => {
    const [escrito, numero, unidade] = Object.values(grupos);
    const antes = texto.slice(0, index);
    const depois = texto.slice(index + escrito.length);

    // "uma hora e meia" não é uma hora.
    if (PADRAO_E_MEIA.test(depois)) {
      return [];
    }

    return {
      minutos: (NUMEROS[numero] ?? Number(numero)) * MINUTOS_DA_UNIDADE[unidade],
      duracao:
        / de $/u.test(antes) &&
        !/antecedencia de $/u.test(antes) &&
        !/^ (?:antes|de antecedencia)\b/u.test(depois),
    };
  });
}

/** Todos os tempos citados, em minutos. @param {string} texto */
export const minutosDitos = (texto) => temposEm(texto).map(({ minutos }) => minutos);

/** Só os que dizem quanto tempo antes. @param {string} texto */
export const antecedenciasDitas = (texto) =>
  temposEm(texto)
    .filter(({ duracao }) => !duracao)
    .map(({ minutos }) => minutos);

/** O canal citado; nulo se nenhum, os dois ou um negado ("não por e-mail"). @param {string} texto */
export function canalDito(texto) {
  const email = /\be-?\s?mails?\b/u.test(texto);
  const whatsapp = /whats|\bzap|\bwpp\b/u.test(texto);

  if (email === whatsapp || /\bnao (?:\p{L}+ ){0,3}(?:e-?\s?mail|whats|zap|wpp)/u.test(texto)) {
    return null;
  }

  return email ? CANAIS_LEMBRETE.EMAIL : CANAIS_LEMBRETE.WHATSAPP;
}

const VERBO_DESLIGAR = String.raw`(?:deslig|desativ|inativ|paus|suspen)`;
const VERBO_LIGAR = String.raw`(?:(?:re)?(?:ligar|liga|ligue|ligad[oa])\b|(?:re)?ativ)`;
const PADRAO_DESLIGAR = new RegExp(`\\b${VERBO_DESLIGAR}`, 'u');
const PADRAO_LIGAR = new RegExp(`\\b${VERBO_LIGAR}`, 'u');
const PADRAO_LIGAR_NEGADO = new RegExp(
  `\\bnao (?:\\p{L}+ )?(?:${VERBO_DESLIGAR}|${VERBO_LIGAR})`,
  'u',
);
const PADRAO_VERBO_LIGAR = /\b(?:re)?(?:ligar|liga|ligue|ligad[oa])\b/gu;

/** Ligar (`true`), desligar (`false`) ou nenhum dos dois. @param {string} texto */
export function ativoDito(texto) {
  if (PADRAO_LIGAR_NEGADO.test(texto)) {
    return null;
  }

  if (PADRAO_DESLIGAR.test(texto)) {
    return false;
  }

  return PADRAO_LIGAR.test(texto) ? true : null;
}

/**
 * O número da opção, quando a mensagem é só a resposta a uma lista numerada ("2)", "o segundo").
 *
 * @param {string} fala
 * @returns {number | null}
 */
export function numeroDaOpcao(fala) {
  const [, numero] =
    /^(?:quero |e |pode ser )?(?:[oa] )?(?:numero |opcao |lembrete )?(\d{1,2}|\p{L}+)$/u.exec(
      fala.replace(/[^\p{L}\p{N}\s]|[ºª]/gu, '').trim(),
    ) ?? [];

  return ORDINAIS[numero?.replace(/a$/u, 'o')] ?? (Number(numero) || null);
}

/** @param {string} texto */
const palavras = (texto) =>
  normalizar(texto)
    .replace(/\be-?\s?mail/gu, 'email')
    .split(/[^\p{L}\p{N}]+/u)
    .filter((palavra) => palavra && !PALAVRAS_VAZIAS.includes(palavra));

/** "reunioes" vale por "reuniao" (compara o começo); palavra curta ("rh", "v2") só inteira. */
const mesmaPalavra = (/** @type {string} */ dita, /** @type {string} */ doNome) =>
  doNome.length < PREFIXO_MIN
    ? dita === doNome
    : dita.startsWith(doNome.slice(0, Math.max(PREFIXO_MIN, doNome.length - SUFIXO_SOLTO)));

/**
 * As opções cujo nome aparece no trecho. "Reunião online" dita por inteiro vence "Reunião", e
 * "Reunião" vence a "Reunião online" dita pela metade. Palavra genérica ("lembrete") sozinha não
 * escolhe nada, a não ser que o trecho seja o nome inteiro.
 *
 * @template T
 * @param {string} trecho
 * @param {T[]} opcoes
 * @param {(opcao: T) => string} nomeDe
 * @returns {T[]}
 */
export function opcoesDitas(trecho, opcoes, nomeDe) {
  const doTrecho = palavras(trecho);
  const achadas = opcoes
    .map((opcao) => {
      const doNome = palavras(nomeDe(opcao));
      const ditas = doNome.filter((nome) => doTrecho.some((dita) => mesmaPalavra(dita, nome)));
      const vale =
        ditas.some((palavra) => !PALAVRAS_GENERICAS.includes(palavra)) ||
        (ditas.length > 0 && doTrecho.join(' ') === doNome.join(' '));

      return { opcao, ditas, inteira: ditas.length === doNome.length, vale };
    })
    .filter(({ vale }) => vale);

  return achadas
    .filter(
      (achada) =>
        !achadas.some(
          (outra) =>
            outra !== achada &&
            outra.inteira &&
            achada.ditas.every((palavra) => outra.ditas.includes(palavra)) &&
            (!achada.inteira || outra.ditas.length > achada.ditas.length),
        ),
    )
    .map(({ opcao }) => opcao);
}

/**
 * Os tipos de tarefa citados no trecho. "E-mail", "WhatsApp" e "Tarefa" são tipos padrão, mas
 * quase sempre querem dizer o canal ou uma tarefa qualquer: só valem ditos como tipo ("tarefas de
 * e-mail", "do tipo Tarefa") ou, em `resposta`, quando são a mensagem inteira. "Ligar" é o verbo,
 * não o tipo "Ligação".
 *
 * @template {{ label: string }} T
 * @param {string} trecho
 * @param {string} fala  a mensagem em que o trecho está
 * @param {T[]} tipos
 * @param {{ resposta?: boolean }} [opcoes]
 */
export function tiposDitos(trecho, fala, tipos, { resposta = false } = {}) {
  const semVerbo = trecho.replace(PADRAO_VERBO_LIGAR, ' ');

  return opcoesDitas(semVerbo, tipos, ({ label }) => label).filter(({ label }) => {
    const nome = normalizar(label);

    if (nome !== 'tarefa' && canalDito(nome) === null) {
      return true;
    }

    return (
      (resposta && palavras(fala).join(' ') === palavras(label).join(' ')) ||
      new RegExp(`\\b(?:tipo(?: de tarefa)?|tarefas?)(?: d[eao]s?)? ${nome}`, 'u').test(fala)
    );
  });
}
