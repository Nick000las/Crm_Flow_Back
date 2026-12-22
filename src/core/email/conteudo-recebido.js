/**
 * @file Texto de um e-mail recebido (M6.4), que é conteúdo hostil: o HTML vira texto simples e
 * nunca é guardado nem devolvido. Funções puras.
 */

const ENTIDADES = Object.freeze({
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  euro: '€',
  ccedil: 'ç',
  Ccedil: 'Ç',
  ordm: 'º',
  ordf: 'ª',
});

/** `&aacute;`, `&Otilde;`: a letra e o acento combinante. */
const ACENTOS = Object.freeze({
  acute: '\u0301',
  grave: '\u0300',
  circ: '\u0302',
  tilde: '\u0303',
  uml: '\u0308',
});

const ENTIDADE = /&(?:#x([0-9a-f]+)|#(\d+)|([a-z]{2,8}));/gi;
const ACENTUADA = /^([a-z])(acute|grave|circ|tilde|uml)$/i;
const MAIOR_CODIGO = 0x10ffff;
const HEXADECIMAL = 16;

/** @param {number} codigo */
const caractere = (codigo) =>
  codigo > 0 && codigo <= MAIOR_CODIGO ? String.fromCodePoint(codigo) : '';

/** @param {string} texto */
const decodificar = (texto) =>
  texto.replace(ENTIDADE, (inteira, hexa, decimal, nome) => {
    if (hexa || decimal) {
      return caractere(hexa ? parseInt(hexa, HEXADECIMAL) : Number(decimal));
    }

    const [, letra, acento] = ACENTUADA.exec(nome) ?? [];

    return letra
      ? `${letra}${ACENTOS[acento.toLowerCase()]}`.normalize('NFC')
      : (ENTIDADES[nome] ?? inteira);
  });

/** @param {string} html */
export function htmlParaTexto(html) {
  const semTags = html
    .replace(/<!--[\s\S]*?(?:-->|$)/g, '')
    .replace(/<(script|style|head|title)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, '')
    .replace(/\s+/g, ' ')
    .replace(/<(?:br|\/p|\/div|\/tr|\/li|\/h[1-6]|\/blockquote)\b[^<>]*>/gi, '\n')
    .replace(/<[^<>]*>/g, '');

  return decodificar(semTags)
    .replace(/[ \t]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** "Em seg., 21 de dez. de 2026, Fulano escreveu:", em uma ou duas linhas (o Gmail quebra). */
const ABERTURA_DO_GMAIL = /^(?:em|on)\b/i;
const FECHO_DO_GMAIL = /(?:escreveu|wrote):\s*$/i;

/** @param {string} texto @returns {number} onde a linha começa, ou -1 */
function inicioDaCitacaoDoGmail(texto) {
  const linhas = texto.split('\n');
  let posicao = 0;

  for (const [indice, linha] of linhas.entries()) {
    const abre = ABERTURA_DO_GMAIL.test(linha) && /\d/.test(linha);

    if (abre && [linha, linhas[indice + 1] ?? ''].some((trecho) => FECHO_DO_GMAIL.test(trecho))) {
      return posicao;
    }

    posicao += linha.length + 1;
  }

  return -1;
}

/** Os outros inícios do e-mail citado: tudo dali em diante sai. */
const INICIOS_DA_CITACAO = Object.freeze([
  /^-{3,}[ \t]*(?:mensagem original|original message|mensagem encaminhada|forwarded message)[ \t]*-{3,}[ \t]*$/im,
  /^_{10,}[ \t]*\n(?=(?:de|from):)/im,
  /^(?:de|from):[^\n]*\n(?:enviad[oa](?: em)?|sent|data|date):/im,
]);

/**
 * A resposta sem o e-mail citado embaixo. Na dúvida (resposta entre as citações, ou nada além
 * delas), o texto volta inteiro.
 *
 * @param {string} texto
 */
export function semCitacao(texto) {
  const normal = texto.replace(/\r\n?/g, '\n');
  const cortes = [
    inicioDaCitacaoDoGmail(normal),
    ...INICIOS_DA_CITACAO.map((inicio) => normal.search(inicio)),
  ].filter((em) => em >= 0);
  const linhas = normal.slice(0, Math.min(...cortes, normal.length)).split('\n');

  while (linhas.length > 0 && /^\s*(?:>.*)?$/.test(/** @type {string} */ (linhas.at(-1)))) {
    linhas.pop();
  }

  return linhas.join('\n').trim() || normal.trim();
}
