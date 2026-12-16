/**
 * @file O catálogo estruturado no bot (S2-AJ02, decisão 1 dos ajustes: preço e composição vêm do
 * catálogo; o RAG fica para FAQ e política). Funções puras sobre o item que o `listarCatalogo`
 * (C3) entrega: a lista compacta do prompt (só o que veio, que já são os ativos com o preço
 * especial vigente; o item relevante à pergunta primeiro; teto de itens e de caracteres), o texto
 * do item como fonte de autoridade para a trava (S2-AJ09) e a precedência (S2-AJ08), sem extrator
 * novo, e os preços que o item autoriza (VEN-04). Item sem estrutura (C3 v2) sai como antes.
 */
import { normalizar } from '../regras/promessas.js';
import { LIMITES_DO_CATALOGO_NO_PROMPT } from './constants.js';

/**
 * @typedef {{ nome: string, inclusao: 'incluso' | 'opcional' | 'nao_incluso',
 *   precoAdicionalCentavos?: number | null, quantidade?: number | null }} ComponenteDoBot
 * @typedef {{
 *   id?: string, nome: string, descricao?: string | null, descricaoCurta?: string,
 *   preco: { centavos: number, aPartirDe: boolean } | null, precoCheio?: number,
 *   especialAte?: string | null, tipo?: string, categoria?: string, unidade?: string,
 *   composicao?: ComponenteDoBot[], prazo?: { texto: string, valor: number | null,
 *   unidade: string | null },
 *   politicaPreco?: 'mostrar' | 'apos_diagnostico' | 'ocultar', midias?: string[],
 * }} ItemDoCatalogoDoBot
 */

const L = LIMITES_DO_CATALOGO_NO_PROMPT;
const { CENTAVOS_POR_REAL, CASAS } = L;
const REAIS = new Intl.NumberFormat('pt-BR', {
  minimumFractionDigits: CASAS,
  maximumFractionDigits: CASAS,
});
const PALAVRA = /[a-z0-9]+/gu;
const VAZIAS = new Set([
  'que',
  'qual',
  'quanto',
  'custa',
  'tem',
  'com',
  'para',
  'por',
  'uma',
  'um',
]);

/** `R$ 1.200,00`. @param {number} centavos */
export const emReais = (centavos) => `R$ ${REAIS.format(centavos / CENTAVOS_POR_REAL)}`;

/** @param {string | null | undefined} iso */
function diaDoMes(iso) {
  if (!iso) {
    return null;
  }

  return new Date(iso).toLocaleDateString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    timeZone: 'America/Sao_Paulo',
  });
}

/** O preço legível, com unidade e preço especial. @param {ItemDoCatalogoDoBot} item */
function precoDoItem(item) {
  if (item.politicaPreco === 'ocultar') {
    return 'preço não é informado pelo bot: passe ao vendedor';
  }

  if (!item.preco) {
    return 'sob consulta';
  }

  const valor = `${item.preco.aPartirDe ? 'a partir de ' : ''}${emReais(item.preco.centavos)}`;
  const unidade = item.unidade ? ` por ${item.unidade}` : '';

  const completo =
    typeof item.precoCheio === 'number'
      ? `${valor}${unidade}, preço especial${
          diaDoMes(item.especialAte) ? ` até ${diaDoMes(item.especialAte)}` : ''
        }; normal ${emReais(item.precoCheio)}`
      : `${valor}${unidade}`;

  return item.politicaPreco === 'apos_diagnostico'
    ? `só informe o preço depois de entender o que o cliente precisa: ${completo}`
    : completo;
}

/** @param {ComponenteDoBot} c */
const nomeDoComponente = (c) =>
  c.quantidade && c.quantidade > 1 ? `${c.quantidade}x ${c.nome}` : c.nome;

/**
 * `inclui: A, B; opcional: C (+R$ 50,00); não inclui: D`, com teto por inclusão.
 *
 * @param {ComponenteDoBot[]} composicao
 */
function composicaoLegivel(composicao) {
  const de = (inclusao) => composicao.filter((c) => c.inclusao === inclusao);
  const lista = (componentes, rotulo, formatar) => {
    if (componentes.length === 0) {
      return [];
    }

    const mostrados = componentes.slice(0, L.COMPONENTES_POR_INCLUSAO).map(formatar);
    const resto = componentes.length - mostrados.length;

    return [`${rotulo}: ${mostrados.join(', ')}${resto > 0 ? ` e mais ${resto}` : ''}`];
  };

  return [
    ...lista(de('incluso'), 'inclui', nomeDoComponente),
    ...lista(de('opcional'), 'opcional', (c) =>
      c.precoAdicionalCentavos === null || c.precoAdicionalCentavos === undefined
        ? `${nomeDoComponente(c)} (cobrado à parte, valor com o vendedor)`
        : `${nomeDoComponente(c)} (+${emReais(c.precoAdicionalCentavos)})`,
    ),
    ...lista(de('nao_incluso'), 'não inclui', nomeDoComponente),
  ];
}

/** @param {string} texto */
const cortar = (texto) => (texto.length > L.DESCRICAO ? `${texto.slice(0, L.DESCRICAO)}…` : texto);

/**
 * Uma linha do item no prompt: `- Kit Pro (R$ 1.200,00): resumo; inclui: A, B; opcional: C
 * (+R$ 50,00); prazo: 5 dias úteis`. Item sem estrutura: `- Nome (preço): descrição`.
 *
 * @param {ItemDoCatalogoDoBot} item
 */
export function linhaDoItem(item) {
  const descricao = item.descricaoCurta ?? item.descricao ?? null;
  const partes = [
    ...composicaoLegivel(item.composicao ?? []),
    ...(item.prazo ? [`prazo: ${item.prazo.texto}`] : []),
    ...((item.midias ?? []).length > 0
      ? [`arquivos para enviar (enviar_arquivo): ${item.midias.join(', ')}`]
      : []),
  ];

  return `- ${item.nome} (${precoDoItem(item)})${descricao ? `: ${cortar(descricao)}` : ''}${
    partes.length > 0 ? `; ${partes.join('; ')}` : ''
  }`;
}

/** As palavras que contam para relevância. @param {string | null | undefined} texto */
function palavras(texto) {
  return new Set(
    (normalizar(String(texto ?? '')).match(PALAVRA) ?? []).filter(
      (p) => p.length >= L.PALAVRA_MINIMA && !VAZIAS.has(p),
    ),
  );
}

/**
 * Quanto o item tem a ver com a pergunta (nome pesa mais que categoria e descrição).
 *
 * @param {ItemDoCatalogoDoBot} item
 * @param {Set<string>} daPergunta
 */
function relevancia(item, daPergunta) {
  if (daPergunta.size === 0) {
    return 0;
  }

  const conta = (texto) => [...palavras(texto)].filter((p) => daPergunta.has(p)).length;

  return (
    conta(item.nome) * L.PESO_DO_NOME +
    conta(item.categoria) +
    conta(item.descricaoCurta ?? item.descricao) +
    conta((item.composicao ?? []).map((c) => c.nome).join(' '))
  );
}

/**
 * O bloco do catálogo no prompt: o item relevante à última pergunta do cliente primeiro (empate
 * mantém a ordem do dono), até `ITENS` itens e `CARACTERES` caracteres. O que fica de fora não
 * deixa de ser fonte da trava: só não vai ao modelo.
 *
 * @param {ItemDoCatalogoDoBot[]} catalogo
 * @param {{ pergunta?: string | null }} [opcoes]
 * @returns {string[]}
 */
export function blocoDoCatalogo(catalogo, { pergunta = null } = {}) {
  if (catalogo.length === 0) {
    return [];
  }

  const daPergunta = palavras(pergunta);
  const ordenados = catalogo
    .map((item, indice) => ({ item, indice, nota: relevancia(item, daPergunta) }))
    .sort((a, b) => b.nota - a.nota || a.indice - b.indice)
    .map(({ item }) => item);
  const temComposicao = catalogo.some((item) => (item.composicao ?? []).length > 0);
  const temMidia = catalogo.some((item) => (item.midias ?? []).length > 0);
  const cabecalho = [
    '',
    'Produtos e serviços (o que não está aqui não tem preço prometido):',
    ...(catalogo.some((item) => item.politicaPreco && item.politicaPreco !== 'mostrar')
      ? [
          'Política de preço: onde diz "só informe o preço depois de entender o que o cliente precisa", ' +
            'faça antes a pergunta de diagnóstico; onde diz "passe ao vendedor", nunca cite valor.',
        ]
      : []),
    ...(temMidia
      ? [
          'Item com "arquivos para enviar": ao explicá-lo, se a ferramenta enviar_arquivo estiver ' +
            'disponível, envie junto o arquivo pelo id indicado (foto ou material do item).',
        ]
      : []),
    ...(temComposicao
      ? [
          'Composição: "inclui" já está no preço; "opcional" é cobrado à parte pelo valor indicado; ' +
            '"não inclui" não faz parte. Nunca ofereça como opcional pago o que está incluso.',
        ]
      : []),
  ];
  const linhas = [];
  let usados = 0;

  for (const item of ordenados.slice(0, L.ITENS)) {
    const linha = linhaDoItem(item);

    if (linhas.length > 0 && usados + linha.length > L.CARACTERES) {
      break;
    }

    linhas.push(linha);
    usados += linha.length;
  }

  const fora = catalogo.length - linhas.length;

  return [
    ...cabecalho,
    ...linhas,
    ...(fora > 0
      ? [
          `(+${fora} itens fora desta lista: se o cliente pedir outro item, diga que vai confirmar.)`,
        ]
      : []),
  ];
}

/** Tokens estimados (4 caracteres por token), para medir o bloco. @param {string} texto */
export const tokensEstimados = (texto) => Math.ceil(texto.length / L.CARACTERES_POR_TOKEN);

/**
 * Só a parte estruturada do item como texto, uma afirmação por frase, para os extratores que a
 * trava (S2-AJ09) e a precedência (S2-AJ08) já têm: "X inclui A." (incluso), "X não inclui B."
 * (não incluso), "C é opcional no X, cobrado à parte: R$ 50,00.", "Prazo do X: 5 dias úteis." e
 * o preço normal quando há preço especial. Item sem estrutura: texto vazio.
 *
 * @param {ItemDoCatalogoDoBot} item
 */
export function textoEstruturadoDoItem(item) {
  const frases = [];

  for (const c of item.composicao ?? []) {
    if (c.inclusao === 'incluso') {
      frases.push(`${item.nome} inclui ${nomeDoComponente(c)}.`);
    } else if (c.inclusao === 'nao_incluso') {
      frases.push(`${item.nome} não inclui ${nomeDoComponente(c)}.`);
    } else {
      frases.push(
        c.precoAdicionalCentavos === null || c.precoAdicionalCentavos === undefined
          ? `${nomeDoComponente(c)} é opcional no ${item.nome}, cobrado à parte.`
          : `${nomeDoComponente(c)} é opcional no ${item.nome}, cobrado à parte: ${emReais(c.precoAdicionalCentavos)}.`,
      );
    }
  }

  if (item.prazo) {
    const numero =
      item.prazo.valor && !/\d/u.test(item.prazo.texto)
        ? ` (${item.prazo.valor} ${item.prazo.unidade ?? 'dias'})`
        : '';

    frases.push(`Prazo do ${item.nome}: ${item.prazo.texto}${numero}.`);
  }

  if (typeof item.precoCheio === 'number') {
    frases.push(`Preço normal do ${item.nome}: ${emReais(item.precoCheio)}.`);
  }

  return frases.join(' ');
}

/**
 * O item inteiro como texto de fonte da trava: `Nome: descrição.` (como antes) seguido da parte
 * estruturada.
 *
 * @param {ItemDoCatalogoDoBot} item
 */
export function textoDoItemParaFontes(item) {
  const estruturado = textoEstruturadoDoItem(item);

  return `${item.nome}: ${item.descricao ?? ''}.${estruturado ? ` ${estruturado}` : ''}`;
}

/**
 * A descrição do item como texto de fonte da precedência: a descrição mais a parte estruturada.
 * Item sem estrutura: a descrição como antes (ou `null`).
 *
 * @param {ItemDoCatalogoDoBot} item
 * @returns {string | null}
 */
export function descricaoDoItemParaFontes(item) {
  const estruturado = textoEstruturadoDoItem(item);

  if (!estruturado) {
    return item.descricao ?? null;
  }

  return item.descricao ? `${item.descricao} ${estruturado}` : estruturado;
}

/**
 * Os valores que o item autoriza além do preço: o normal quando há preço especial e o adicional
 * de cada opcional.
 *
 * @param {ItemDoCatalogoDoBot} item
 * @returns {number[]}
 */
export function precosExtrasDoItem(item) {
  if (item.politicaPreco === 'ocultar') {
    return [];
  }

  return [
    ...(typeof item.precoCheio === 'number' ? [item.precoCheio] : []),
    ...(item.composicao ?? [])
      .filter((c) => c.inclusao === 'opcional' && Number.isInteger(c.precoAdicionalCentavos))
      .map((c) => /** @type {number} */ (c.precoAdicionalCentavos)),
  ];
}

/**
 * Todos os valores que o item autoriza a citar: o preço (o vigente) e os extras.
 *
 * @param {ItemDoCatalogoDoBot} item
 * @returns {number[]}
 */
export function precosDoItem(item) {
  if (item.politicaPreco === 'ocultar') {
    return [];
  }

  return [...(item.preco ? [item.preco.centavos] : []), ...precosExtrasDoItem(item)];
}
