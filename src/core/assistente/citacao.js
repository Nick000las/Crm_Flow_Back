/**
 * @file Lê, no que o cliente escreveu, o nome ou o número de uma opção (M8.2): o que todo alvo do
 * assistente precisa. Funções puras; na dúvida devolvem mais de uma opção ou nenhuma, e o
 * assistente pergunta.
 */
import { LEITURA_DE_OPCOES } from './constants.js';
import { normalizar } from './conversa.js';

const { PREFIXO_MIN, SUFIXO_SOLTO, PALAVRAS_VAZIAS, PALAVRAS_GENERICAS, TITULOS, ORDINAIS } = LEITURA_DE_OPCOES;

/**
 * O número da opção, quando a mensagem é só a resposta a uma lista numerada ("2)", "o segundo").
 *
 * @param {string} fala
 * @returns {number | null}
 */
export function numeroDaOpcao(fala) {
  const [, numero] =
    /^(?:quero |e |pode ser )?(?:[oa] )?(?:numero |opcao |lembrete |regra )?(\d{1,2}|\p{L}+)$/u.exec(
      fala.replace(/[^\p{L}\p{N}\s]|[ºª]/gu, '').trim(),
    ) ?? [];

  return ORDINAIS[numero?.replace(/a$/u, 'o')] ?? (Number(numero) || null);
}

/** As palavras que dizem algo. @param {string} texto */
export const palavras = (texto) =>
  normalizar(texto)
    .replace(/\be-?\s?mail/gu, 'email')
    .split(/[^\p{L}\p{N}]+/u)
    .filter((palavra) => palavra && !PALAVRAS_VAZIAS.includes(palavra));

/** @param {string} palavra "consultas" e "consulta", "comissoes" e "comissao" */
const singular = (palavra) => palavra.replace(/[ao]es$/u, 'ao').replace(/s$/u, '');

/** O nome da opção foi dito por inteiro, a menos do plural. @param {string} texto @param {string} nome */
export function nomeInteiroDito(texto, nome) {
  const ditas = ` ${palavras(texto).map(singular).join(' ')} `;
  const doNome = palavras(nome).map(singular).join(' ');

  return doNome !== '' && ditas.includes(` ${doNome} `);
}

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
 * @param {{ mesma?: typeof mesmaPalavra, primeiroNome?: boolean }} [como] como comparar as
 *   palavras, e se a primeira do nome tem de ter sido dita
 * @returns {T[]}
 */
export function opcoesDitas(
  trecho,
  opcoes,
  nomeDe,
  { mesma = mesmaPalavra, primeiroNome = false } = {},
) {
  const doTrecho = palavras(trecho);
  const achadas = opcoes
    .map((opcao) => {
      const doNome = palavras(nomeDe(opcao));
      const ditas = doNome.filter((nome) => doTrecho.some((dita) => mesma(dita, nome)));
      const vale =
        (!primeiroNome || ditas.includes(doNome[0])) &&
        (ditas.some((palavra) => !PALAVRAS_GENERICAS.includes(palavra)) ||
          (ditas.length > 0 && doTrecho.join(' ') === doNome.join(' ')));

      const exata = doNome.every((nome) => doTrecho.includes(nome));
      const por = doTrecho.filter((dita) => doNome.some((nome) => mesma(dita, nome)));

      return { opcao, exata, por, ditas, inteira: ditas.length === doNome.length, vale };
    })
    .filter(({ vale }) => vale);

  // "Implantodontia" dita por inteiro não é também o "Implante", que só tem o mesmo começo.
  const exatas = achadas.filter(({ exata }) => exata).flatMap(({ ditas }) => ditas);

  return achadas
    .filter(({ exata, por }) => exata || !por.every((palavra) => exatas.includes(palavra)))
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

/** @param {string} nome */
const semTitulo = (nome) => {
  const partes = palavras(nome);
  const inicio = partes.findIndex((parte) => !TITULOS.includes(parte));

  return partes.slice(Math.max(inicio, 0)).join(' ');
};

/**
 * As pessoas citadas. Mais rígido que `opcoesDitas`: "Paulo" não é "Paula", e o sobrenome sozinho
 * não basta ("15 dias" não é a "Carla Dias").
 *
 * @template {{ nome: string }} T
 * @param {string} trecho
 * @param {T[]} pessoas
 */
export const pessoasDitas = (trecho, pessoas) =>
  [
    ...new Set(
      // "João e Pedro" são dois, não o "João Pedro".
      normalizar(trecho)
        .split(/\be\b/u)
        .flatMap((parte) =>
          opcoesDitas(parte, pessoas, ({ nome }) => semTitulo(nome), {
            mesma: (dita, doNome) => dita === doNome,
            primeiroNome: true,
          }),
        ),
    ),
  ];
