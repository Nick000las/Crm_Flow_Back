/**
 * @file Extração do texto principal de uma página (S2-C02), sem dependência externa e SEM
 * executar nada: um tokenizador mínimo lê o HTML como texto. Funções puras.
 *
 * Fica: título, URL canônica e o texto visível do conteúdo principal (`main`/`article` se
 * houver texto suficiente; senão o corpo todo). Sai: `script`, `style`, `noscript`, `template`,
 * `svg`, `iframe`, `nav`, `footer`, `aside`, `form` (e controles), mídia, comentários e tudo
 * que a página esconde (`hidden`, `aria-hidden`, `display:none`, `visibility:hidden`, fonte ou
 * opacidade zero), que é onde se costuma plantar instrução para o modelo. O que sobra passa
 * pela limpeza de caracteres invisíveis do C01 e pelo mascaramento de dados sensíveis do C11.
 * O resultado é DADO: nunca vira instrução.
 *
 * Limitações: página montada por JavaScript no navegador chega vazia; tabelas viram linhas de
 * texto; não há leitura de `iframe`.
 */
import { TextDecoder } from 'node:util';

import { mascararDadosSensiveis } from '#modules/nucleo/atendimento/bot/protecao/mascarar.js';

import { ErroDeExtracao } from '../extracao/erro.js';
import { decodificarTexto, limparTexto } from '../extracao/texto.js';
import { LIMITES_DA_IMPORTACAO, MOTIVOS_DA_IMPORTACAO } from './constants.js';
import { ErroDeImportacao } from './erro.js';

const FORMULARIOS = 'form';
const IGNORADAS = new Set([
  'nav',
  'footer',
  'aside',
  'select',
  'button',
  'noscript',
  'template',
  'svg',
  'iframe',
  'object',
  'canvas',
  'audio',
  'video',
  'dialog',
  'datalist',
  'map',
]);
const VAZIAS = new Set(['input', 'embed', 'img', 'br', 'hr', 'meta', 'link', 'source', 'wbr']);
const BRUTAS = new Set(['script', 'style', 'textarea']);
const BLOCOS = new Set([
  'p',
  'div',
  'br',
  'li',
  'ul',
  'ol',
  'tr',
  'table',
  'section',
  'article',
  'main',
  'header',
  'blockquote',
  'pre',
  'hr',
  'dd',
  'dt',
  'dl',
  'figure',
  'figcaption',
  'address',
  'details',
  'summary',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
]);
const CONTEUDO = new Set(['main', 'article']);
const TITULOS = new Set(['h1']);
const ESCONDIDO =
  /display\s*:\s*none|visibility\s*:\s*hidden|font-size\s*:\s*0(?:px|em|rem|%|pt)?\s*(?:;|$)|opacity\s*:\s*0(?:\.0+)?\s*(?:;|$)/iu;
const TOKEN =
  /<!--[\s\S]*?(?:-->|$)|<!\[CDATA\[[\s\S]*?(?:\]\]>|$)|<[!?][^>]*>|<(\/?)([a-zA-Z][a-zA-Z0-9:-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>|<|[^<]+/gu;
const ATRIBUTO = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/gu;
const BASE_HEXA = 16;
const BASE_DECIMAL = 10;
const CODIGO_MAXIMO = 0x10ffff;
const ESPACOS = /[\t\f\v\p{Zs}]+/gu;
const CORTE_DA_PARTE_FINAL = 0.8;
const SONDAGEM_DO_CHARSET = 2_048;
const PREFIXO_HEXA = 2;

/** Entidades nomeadas: as de pontuação e todas as letras acentuadas do português. */
const ENTIDADES = new Map([
  ['amp', '&'],
  ['lt', '<'],
  ['gt', '>'],
  ['quot', '"'],
  ['apos', "'"],
  ['nbsp', ' '],
  ['ndash', '–'],
  ['mdash', '—'],
  ['hellip', '…'],
  ['laquo', '«'],
  ['raquo', '»'],
  ['lsquo', '‘'],
  ['rsquo', '’'],
  ['ldquo', '“'],
  ['rdquo', '”'],
  ['bull', '•'],
  ['middot', '·'],
  ['copy', '©'],
  ['reg', '®'],
  ['deg', '°'],
  ['ordm', 'º'],
  ['ordf', 'ª'],
  ['euro', '€'],
  ['ccedil', 'ç'],
  ['Ccedil', 'Ç'],
  ['ntilde', 'ñ'],
  ['Ntilde', 'Ñ'],
]);
const MARCAS = { acute: '́', grave: '̀', circ: '̂', tilde: '̃', uml: '̈' };

for (const letra of 'aeiouAEIOU') {
  for (const [nome, marca] of Object.entries(MARCAS)) {
    ENTIDADES.set(`${letra}${nome}`, `${letra}${marca}`.normalize('NFC'));
  }
}

/** @param {string} texto */
function decodificarEntidades(texto) {
  return texto.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/giu, (inteiro, corpo) => {
    if (corpo.startsWith('#')) {
      const codigo = /^#x/iu.test(corpo)
        ? Number.parseInt(corpo.slice(PREFIXO_HEXA), BASE_HEXA)
        : Number.parseInt(corpo.slice(1), BASE_DECIMAL);

      return codigo > 0 && codigo <= CODIGO_MAXIMO ? String.fromCodePoint(codigo) : '';
    }

    return ENTIDADES.get(corpo) ?? inteiro;
  });
}

/** @param {string} texto  atributos de uma tag */
function atributos(texto) {
  /** @type {Record<string, string>} */
  const mapa = {};

  for (const [, nome, aspas, apostrofo, solto] of texto.matchAll(ATRIBUTO)) {
    mapa[nome.toLowerCase()] ??= decodificarEntidades(aspas ?? apostrofo ?? solto ?? '');
  }

  return mapa;
}

/** @param {Record<string, string>} atributo */
const escondido = (atributo) =>
  'hidden' in atributo ||
  atributo['aria-hidden']?.trim().toLowerCase() === 'true' ||
  ESCONDIDO.test(atributo.style ?? '');

/** @param {string} texto */
const compactar = (texto) => texto.replace(ESPACOS, ' ').replace(/\s+/gu, ' ').trim();

/**
 * Percorre o HTML e junta título, canônica, texto do conteúdo principal e texto do corpo.
 *
 * @param {string} html
 * @param {{ removerFormularios: boolean }} opcoes
 */
function percorrer(html, { removerFormularios }) {
  const saida = { titulo: '', og: '', h1: '', canonica: '', principal: [''], corpo: [''] };
  /** @type {{ nome: string, profundidade: number } | null} */
  let ignorando = null;
  let dentroDoConteudo = 0;
  let dentroDoH1 = false;
  let resultado;

  TOKEN.lastIndex = 0;

  while ((resultado = TOKEN.exec(html)) !== null) {
    const [inteiro, fecha, nomeBruto, resto] = resultado;

    if (nomeBruto === undefined) {
      if (!inteiro.startsWith('<') || inteiro === '<') {
        if (!ignorando) {
          const texto = decodificarEntidades(inteiro);

          saida.corpo.push(texto);

          if (dentroDoConteudo > 0) {
            saida.principal.push(texto);
          }

          if (dentroDoH1) {
            saida.h1 += texto;
          }
        }
      }

      continue;
    }

    const nome = nomeBruto.toLowerCase();
    const abre = fecha !== '/';
    const autoFechada = resto.trimEnd().endsWith('/');

    if (abre && nome === 'meta') {
      const meta = atributos(resto);

      if (meta.property?.toLowerCase() === 'og:title' && !saida.og) {
        saida.og = compactar(meta.content ?? '');
      }
    }

    if (abre && nome === 'link') {
      const ligacao = atributos(resto);

      if (/(?:^|\s)canonical(?:\s|$)/iu.test(ligacao.rel ?? '') && !saida.canonica) {
        saida.canonica = (ligacao.href ?? '').trim();
      }
    }

    if (abre && (BRUTAS.has(nome) || nome === 'title') && !autoFechada) {
      const fim = html.toLowerCase().indexOf(`</${nome}`, TOKEN.lastIndex);
      const parada = fim === -1 ? html.length : fim;

      if (nome === 'title' && !saida.titulo) {
        saida.titulo = compactar(decodificarEntidades(html.slice(TOKEN.lastIndex, parada)));
      }

      const fechamento = html.indexOf('>', parada);

      TOKEN.lastIndex = fechamento === -1 ? html.length : fechamento + 1;
      continue;
    }

    if (ignorando) {
      if (nome === ignorando.nome && !VAZIAS.has(nome)) {
        ignorando.profundidade += abre ? 1 : -1;

        if (ignorando.profundidade === 0) {
          ignorando = null;
        }
      }

      continue;
    }

    if (abre && !VAZIAS.has(nome) && !autoFechada) {
      const ignorada =
        IGNORADAS.has(nome) ||
        (removerFormularios && nome === FORMULARIOS) ||
        escondido(atributos(resto));

      if (ignorada) {
        ignorando = { nome, profundidade: 1 };
        continue;
      }
    }

    if (CONTEUDO.has(nome)) {
      dentroDoConteudo = Math.max(0, dentroDoConteudo + (abre ? 1 : -1));
    }

    if (TITULOS.has(nome)) {
      dentroDoH1 = abre;
    }

    if (BLOCOS.has(nome)) {
      const quebra = /^h\d$/u.test(nome) ? '\n\n' : '\n';

      saida.corpo.push(quebra);

      if (dentroDoConteudo > 0) {
        saida.principal.push(quebra);
      }
    }
  }

  return saida;
}

/**
 * Normaliza o texto: espaços colapsados, linhas aparadas, no máximo uma linha em branco e sem
 * linha repetida em seguida (menus e rodapés repetidos).
 *
 * @param {string} texto
 */
export function normalizarTexto(texto) {
  const linhas = texto.split('\n').map((linha) => linha.replace(ESPACOS, ' ').trim());
  /** @type {string[]} */
  const saida = [];

  for (const linha of linhas) {
    const anterior = saida.at(-1);

    if (linha === '' && (anterior === '' || anterior === undefined)) {
      continue;
    }

    if (linha !== '' && linha === saida.findLast((outra) => outra !== '')) {
      continue;
    }

    saida.push(linha);
  }

  return saida.join('\n').trim();
}

/**
 * @param {Buffer} corpo
 * @param {string | null} charset  o do cabeçalho `Content-Type`
 * @returns {string}
 */
function decodificarCorpo(corpo, charset) {
  const marcado =
    charset ??
    corpo
      .subarray(0, SONDAGEM_DO_CHARSET)
      .toString('latin1')
      .match(/<meta[^>]+charset\s*=\s*["']?([a-z0-9_-]+)/iu)?.[1]
      ?.toLowerCase() ??
    null;

  if (marcado) {
    try {
      return new TextDecoder(marcado).decode(corpo);
    } catch {
      // Charset desconhecido: cai na detecção padrão (UTF-8, depois Windows-1252).
    }
  }

  return decodificarTexto(corpo);
}

/** @param {string} texto */
function cortar(texto) {
  const maximo = LIMITES_DA_IMPORTACAO.CARACTERES_MAXIMOS;

  if (texto.length <= maximo) {
    return { texto, truncado: false };
  }

  const corte = texto.slice(0, maximo);
  const quebra = corte.lastIndexOf('\n');

  return {
    texto: (quebra > maximo * CORTE_DA_PARTE_FINAL ? corte.slice(0, quebra) : corte).trimEnd(),
    truncado: true,
  };
}

/** @param {string} href @param {string} base */
function canonicaValida(href, base) {
  if (!href) {
    return null;
  }

  try {
    const url = new URL(href, base);

    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) {
      return null;
    }

    url.hash = '';

    return url.href.length <= LIMITES_DA_IMPORTACAO.URL_MAXIMA ? url.href : null;
  } catch {
    return null;
  }
}

/** @param {string} urlFinal */
function tituloDaUrl(urlFinal) {
  const { hostname, pathname } = new URL(urlFinal);

  return `${hostname}${pathname === '/' ? '' : pathname}`;
}

/**
 * Do corpo HTTP ao texto da página.
 *
 * @param {{ corpo: Buffer, tipo: string, charset: string | null, urlFinal: string }} pagina
 * @returns {{ titulo: string, canonica: string | null, texto: string, truncado: boolean }}
 */
export function extrairDaPagina({ corpo, tipo, charset, urlFinal }) {
  let decodificado;

  try {
    decodificado = limparTexto(decodificarCorpo(corpo, charset));
  } catch (erro) {
    if (erro instanceof ErroDeExtracao) {
      throw new ErroDeImportacao(MOTIVOS_DA_IMPORTACAO.TIPO_NAO_ACEITO);
    }

    throw erro;
  }

  let titulo = '';
  let canonica = null;
  let texto;

  if (tipo === 'text/plain') {
    texto = normalizarTexto(decodificado);
  } else {
    let achado = percorrer(decodificado, { removerFormularios: true });
    let principal = normalizarTexto(achado.principal.join(''));
    let todo = normalizarTexto(achado.corpo.join(''));

    // Página inteira dentro de um `<form>` (comum em sites antigos): refaz sem tirar os formulários.
    if (
      todo.length < LIMITES_DA_IMPORTACAO.CARACTERES_MINIMOS &&
      /<form[\s>]/iu.test(decodificado)
    ) {
      achado = percorrer(decodificado, { removerFormularios: false });
      principal = normalizarTexto(achado.principal.join(''));
      todo = normalizarTexto(achado.corpo.join(''));
    }

    titulo = achado.titulo || achado.og || compactar(achado.h1);
    canonica = canonicaValida(achado.canonica, urlFinal);
    texto = principal.length >= LIMITES_DA_IMPORTACAO.PRINCIPAL_MINIMO ? principal : todo;
  }

  texto = normalizarTexto(String(mascararDadosSensiveis(texto) ?? ''));

  if (texto.length < LIMITES_DA_IMPORTACAO.CARACTERES_MINIMOS) {
    throw new ErroDeImportacao(MOTIVOS_DA_IMPORTACAO.SEM_TEXTO);
  }

  const { texto: cortado, truncado } = cortar(texto);

  return {
    titulo: (titulo || tituloDaUrl(urlFinal)).slice(0, LIMITES_DA_IMPORTACAO.TITULO_MAXIMO),
    canonica,
    texto: cortado,
    truncado,
  };
}
