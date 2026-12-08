/**
 * @file Promessas proibidas (S1-C07, SEG-04): monta a lista que vai ao prompt (padrão, mais a
 * lista própria do dono e os termos das instruções) e confere o TEXTO DE SAÍDA do modelo, depois da resposta. O
 * prompt pede; o filtro garante. Funções puras.
 */
import {
  LIMITES_DAS_PROMESSAS_DO_DONO,
  LINHA_DE_PROMESSAS_DO_DONO,
  PROMESSA_DO_DONO,
  PROMESSAS_PROIBIDAS_PADRAO,
} from './constants.js';

/**
 * @typedef {import('../../conhecimento/contexto.service.js').ContextoDoNegocio} ContextoDoNegocio
 * @typedef {import('../decisao.js').ItemDoCatalogoDaRodada} ItemDoCatalogoDaRodada
 */

/**
 * Minúsculas, sem acento e com espaço único: a forma em que os padrões casam.
 *
 * @param {string} texto
 */
export function normalizar(texto) {
  return texto.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/gu, ' ').trim();
}

/**
 * Termos que o dono proibiu nas instruções (C11), em linhas como "Não prometa: a, b; c". Seguem
 * valendo ao lado da lista própria (`promessas_proibidas`, 0103), ver `termosProibidosDoDono`.
 *
 * @param {string | null | undefined} instrucoes
 * @returns {string[]}  os termos como o dono escreveu (sem ponto final), sem repetidos
 */
export function promessasDoDono(instrucoes) {
  if (!instrucoes) {
    return [];
  }

  const termos = new Map();

  for (const linha of instrucoes.matchAll(LINHA_DE_PROMESSAS_DO_DONO)) {
    for (const parte of linha[1].split(/[,;]/u)) {
      const termo = parte
        .trim()
        .replace(/[.!]+$/u, '')
        .trim();
      const chave = normalizar(termo);

      if (
        chave.length >= LIMITES_DAS_PROMESSAS_DO_DONO.CARACTERES_MIN &&
        termo.length <= LIMITES_DAS_PROMESSAS_DO_DONO.CARACTERES_MAX &&
        !termos.has(chave)
      ) {
        termos.set(chave, termo);
      }
    }
  }

  return [...termos.values()].slice(0, LIMITES_DAS_PROMESSAS_DO_DONO.TERMOS);
}

/**
 * Tudo o que o dono proibiu: a lista própria (tela de configuração, S1-C07) e os termos das
 * instruções, sem repetidos (sem diferenciar maiúscula e acento), na ordem: lista, instruções.
 * Somado à lista padrão no prompt e no filtro de saída.
 *
 * @param {Pick<ContextoDoNegocio, 'instrucoes'> & { promessasProibidas?: string[] }} contexto
 * @returns {string[]}
 */
export function termosProibidosDoDono(contexto) {
  const termos = new Map();

  for (const termo of [
    ...(contexto.promessasProibidas ?? []),
    ...promessasDoDono(contexto.instrucoes),
  ]) {
    const chave = normalizar(termo);

    if (chave.length >= LIMITES_DAS_PROMESSAS_DO_DONO.CARACTERES_MIN && !termos.has(chave)) {
      termos.set(chave, termo);
    }
  }

  return [...termos.values()];
}

/**
 * O que a base prevê: FAQ, dados fixos e catálogo (as instruções não liberam promessa).
 *
 * @param {ContextoDoNegocio} contexto
 * @param {ItemDoCatalogoDaRodada[]} catalogo
 */
function textoDaBase(contexto, catalogo) {
  return normalizar(
    [
      ...contexto.faq.flatMap((item) => [item.pergunta, item.resposta]),
      ...contexto.dadosFixos.flatMap((dado) => [dado.rotulo, dado.valor]),
      ...catalogo.flatMap((item) => [item.nome, item.descricao ?? '']),
    ].join('\n'),
  );
}

/**
 * As linhas do prompt com a lista de promessas proibidas.
 *
 * @param {ContextoDoNegocio} contexto
 * @returns {string[]}
 */
export function linhasDasPromessas(contexto) {
  const doDono = termosProibidosDoDono(contexto);

  return [
    '- Nunca prometa o que a base não prevê, em especial:',
    ...PROMESSAS_PROIBIDAS_PADRAO.map((promessa) => `  - ${promessa.descricao};`),
    ...doDono.map((termo) => `  - ${termo} (proibido pelo dono);`),
    '  Se o cliente pedir algo assim e a base não cobrir, transborde com "motivo": "sem_informacao".',
  ];
}

/**
 * Confere o texto que vai ao cliente. Promessa padrão só barra se a base não prevê o mesmo
 * assunto; termo do dono barra sempre.
 *
 * @param {string | null} texto
 * @param {{ contexto: ContextoDoNegocio, catalogo: ItemDoCatalogoDaRodada[] }} base
 * @returns {string | null}  o código da promessa achada, ou `null`
 */
export function promessaProibida(texto, { contexto, catalogo }) {
  if (!texto) {
    return null;
  }

  const saida = normalizar(texto);

  for (const termo of termosProibidosDoDono(contexto)) {
    if (saida.includes(normalizar(termo))) {
      return PROMESSA_DO_DONO;
    }
  }

  const achadas = PROMESSAS_PROIBIDAS_PADRAO.filter((promessa) =>
    promessa.padroes.some((padrao) => padrao.test(saida)),
  );

  if (achadas.length === 0) {
    return null;
  }

  const prevista = textoDaBase(contexto, catalogo);
  const naoPrevista = achadas.find(
    (promessa) => !promessa.padroes.some((padrao) => padrao.test(prevista)),
  );

  return naoPrevista?.codigo ?? null;
}
