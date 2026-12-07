/**
 * @file Validação dos templates antes de mandar à Meta (S1-F01, C10): as regras da Meta para nome,
 * texto, variáveis e botões, em funções puras, sem rede.
 */
import {
  CATEGORIAS_ACEITAS,
  LIMITES_DO_TEMPLATE,
  PADRAO_DO_IDIOMA,
  PADRAO_DO_NOME,
  PADRAO_DO_TELEFONE,
  TIPOS_DE_BOTAO,
} from './constants.js';

/**
 * @typedef {{ posicao: number, exemplo: string, campo?: string | null }} VariavelDoTemplate
 * @typedef {{
 *   tipo: string, texto: string, url?: string | null, telefone?: string | null,
 *   exemplo?: string | null,
 * }} BotaoDoTemplate
 * @typedef {{
 *   nome: string, idioma: string, categoria: string, cabecalho?: string | null, corpo: string,
 *   rodape?: string | null, variaveis: VariavelDoTemplate[], botoes: BotaoDoTemplate[],
 * }} DadosDoTemplate
 * @typedef {{ campo: string, mensagem: string }} Problema
 */

const VARIAVEL = /\{\{(\d+)\}\}/g;
const CHAVES = /\{\{|\}\}/;
const SUFIXO_DE_URL_DINAMICA = '{{1}}';
const QUEBRA_OU_TABULACAO = /[\n\r\t]/;
const PRIMEIRA_POSICAO = 1;

/**
 * As posições de `{{n}}` do texto, na ordem em que aparecem (com repetição).
 *
 * @param {string} texto
 * @returns {number[]}
 */
export function posicoesDasVariaveis(texto) {
  return [...texto.matchAll(VARIAVEL)].map(([, posicao]) => Number(posicao));
}

/** @param {string} texto */
const semVariaveis = (texto) => texto.replaceAll(VARIAVEL, '');

/**
 * Exemplo da variável: texto curto, sem quebra de linha nem tabulação.
 *
 * @param {unknown} exemplo
 */
function exemploValido(exemplo) {
  return (
    typeof exemplo === 'string' &&
    exemplo.trim().length > 0 &&
    exemplo.length <= LIMITES_DO_TEMPLATE.EXEMPLO_MAX &&
    !QUEBRA_OU_TABULACAO.test(exemplo)
  );
}

/**
 * Corpo: tamanho, `{{n}}` bem formadas e sequenciais a partir de 1, nenhuma no começo nem no fim
 * do texto, e um exemplo (obrigatório na Meta) para cada uma.
 *
 * @param {DadosDoTemplate} dados
 * @returns {Problema[]}
 */
function problemasDoCorpo({ corpo, variaveis }) {
  /** @type {Problema[]} */
  const problemas = [];
  const texto = corpo.trim();

  if (texto.length === 0) {
    return [{ campo: 'corpo', mensagem: 'Informe o texto da mensagem.' }];
  }

  if (corpo.length > LIMITES_DO_TEMPLATE.CORPO_MAX) {
    problemas.push({
      campo: 'corpo',
      mensagem: `O texto aceita até ${LIMITES_DO_TEMPLATE.CORPO_MAX} caracteres.`,
    });
  }

  if (CHAVES.test(semVariaveis(corpo))) {
    problemas.push({
      campo: 'corpo',
      mensagem: 'Escreva as variáveis como {{1}}, {{2}}... (só número, sem espaços).',
    });
  }

  const posicoes = [...new Set(posicoesDasVariaveis(corpo))].toSorted((a, b) => a - b);
  const sequencial = posicoes.every((posicao, indice) => posicao === indice + PRIMEIRA_POSICAO);

  if (!sequencial) {
    problemas.push({
      campo: 'corpo',
      mensagem: 'As variáveis precisam ser sequenciais, a partir de {{1}}, sem pular número.',
    });
  }

  if (/^\{\{\d+\}\}/.test(texto) || /\{\{\d+\}\}$/.test(texto)) {
    problemas.push({
      campo: 'corpo',
      mensagem: 'A Meta não aceita variável no começo nem no fim do texto.',
    });
  }

  problemas.push(...problemasDosExemplos(posicoes, variaveis));

  return problemas;
}

/**
 * @param {number[]} posicoes
 * @param {VariavelDoTemplate[]} variaveis
 * @returns {Problema[]}
 */
function problemasDosExemplos(posicoes, variaveis) {
  /** @type {Problema[]} */
  const problemas = [];
  const dadas = new Map(variaveis.map((variavel) => [variavel.posicao, variavel]));

  for (const posicao of posicoes) {
    if (!exemploValido(dadas.get(posicao)?.exemplo)) {
      problemas.push({
        campo: 'variaveis',
        mensagem: `Informe um exemplo curto, em uma linha, para a variável {{${posicao}}}.`,
      });
    }
  }

  const sobrando = [...dadas.keys()].filter((posicao) => !posicoes.includes(posicao));

  if (sobrando.length > 0 || dadas.size !== variaveis.length) {
    problemas.push({
      campo: 'variaveis',
      mensagem: 'Há exemplo de variável que não está no texto, ou repetido.',
    });
  }

  return problemas;
}

/**
 * Cabeçalho e rodapé: só texto, sem variável (Sprint 1), com o limite da Meta.
 *
 * @param {'cabecalho' | 'rodape'} campo
 * @param {string | null | undefined} valor
 * @param {number} maximo
 * @returns {Problema[]}
 */
function problemasDoTextoFixo(campo, valor, maximo) {
  if (valor === null || valor === undefined || valor === '') {
    return [];
  }

  if (valor.length > maximo) {
    return [{ campo, mensagem: `Use até ${maximo} caracteres.` }];
  }

  if (CHAVES.test(valor)) {
    return [{ campo, mensagem: 'Cabeçalho e rodapé não aceitam variável por enquanto.' }];
  }

  return [];
}

/**
 * @param {BotaoDoTemplate} botao
 * @param {string} campo
 * @returns {Problema[]}
 */
function problemasDoBotao(botao, campo) {
  /** @type {Problema[]} */
  const problemas = [];
  const texto = botao.texto?.trim() ?? '';

  if (texto.length === 0 || texto.length > LIMITES_DO_TEMPLATE.BOTAO_TEXTO_MAX) {
    problemas.push({
      campo,
      mensagem: `O texto do botão tem de ter de 1 a ${LIMITES_DO_TEMPLATE.BOTAO_TEXTO_MAX} caracteres.`,
    });
  }

  if (botao.tipo === TIPOS_DE_BOTAO.URL) {
    problemas.push(...problemasDaUrl(botao, campo));
  }

  if (botao.tipo === TIPOS_DE_BOTAO.TELEFONE && !PADRAO_DO_TELEFONE.test(botao.telefone ?? '')) {
    problemas.push({ campo, mensagem: 'Informe o telefone com + e DDI (ex.: +5511999990000).' });
  }

  return problemas;
}

/**
 * URL do botão: https, até o limite, estática ou terminada em `{{1}}` (com exemplo).
 *
 * @param {BotaoDoTemplate} botao
 * @param {string} campo
 * @returns {Problema[]}
 */
function problemasDaUrl({ url, exemplo }, campo) {
  const endereco = url ?? '';
  const dinamica = endereco.endsWith(SUFIXO_DE_URL_DINAMICA);
  const base = dinamica ? endereco.slice(0, -SUFIXO_DE_URL_DINAMICA.length) : endereco;

  if (
    endereco.length > LIMITES_DO_TEMPLATE.URL_MAX ||
    !base.startsWith('https://') ||
    CHAVES.test(base) ||
    !URL.canParse(base)
  ) {
    return [
      {
        campo,
        mensagem: 'Informe uma URL https válida; só o final pode ser a variável {{1}}.',
      },
    ];
  }

  if (dinamica && !(URL.canParse(exemplo ?? '') && (exemplo ?? '').startsWith('https://'))) {
    return [{ campo, mensagem: 'Informe um exemplo de URL completa (https) para a variável.' }];
  }

  return [];
}

/**
 * Botões: no máximo 10, 2 de URL e 1 de telefone; os de resposta rápida ficam juntos.
 *
 * @param {BotaoDoTemplate[]} botoes
 * @returns {Problema[]}
 */
function problemasDosBotoes(botoes) {
  /** @type {Problema[]} */
  const problemas = botoes.flatMap((botao, indice) => problemasDoBotao(botao, `botoes.${indice}`));
  const conta = (/** @type {string} */ tipo) =>
    botoes.filter((botao) => botao.tipo === tipo).length;

  if (botoes.length > LIMITES_DO_TEMPLATE.BOTOES_MAX) {
    problemas.push({
      campo: 'botoes',
      mensagem: `Use no máximo ${LIMITES_DO_TEMPLATE.BOTOES_MAX} botões.`,
    });
  }

  if (conta(TIPOS_DE_BOTAO.URL) > LIMITES_DO_TEMPLATE.BOTOES_URL_MAX) {
    problemas.push({
      campo: 'botoes',
      mensagem: `Use no máximo ${LIMITES_DO_TEMPLATE.BOTOES_URL_MAX} botões de link.`,
    });
  }

  if (conta(TIPOS_DE_BOTAO.TELEFONE) > LIMITES_DO_TEMPLATE.BOTOES_TELEFONE_MAX) {
    problemas.push({
      campo: 'botoes',
      mensagem: `Use no máximo ${LIMITES_DO_TEMPLATE.BOTOES_TELEFONE_MAX} botão de telefone.`,
    });
  }

  if (!respostasRapidasJuntas(botoes)) {
    problemas.push({
      campo: 'botoes',
      mensagem: 'Os botões de resposta rápida precisam ficar juntos, no começo ou no fim da lista.',
    });
  }

  return problemas;
}

/**
 * Os botões de resposta rápida formam um bloco só (regra da Meta).
 *
 * @param {BotaoDoTemplate[]} botoes
 */
function respostasRapidasJuntas(botoes) {
  const indices = botoes.flatMap((botao, indice) =>
    botao.tipo === TIPOS_DE_BOTAO.RESPOSTA_RAPIDA ? [indice] : [],
  );

  return indices.every((indice, posicao) => posicao === 0 || indice === indices[posicao - 1] + 1);
}

/**
 * Tudo o que a Meta exige, antes de mandar. Devolve a lista de problemas (vazia = pode enviar),
 * cada um com o campo e uma mensagem em português para a tela.
 *
 * @param {DadosDoTemplate} dados
 * @returns {Problema[]}
 */
export function validarParaEnvio(dados) {
  /** @type {Problema[]} */
  const problemas = [];

  if (!CATEGORIAS_ACEITAS.includes(dados.categoria)) {
    problemas.push({
      campo: 'categoria',
      mensagem: 'Use a categoria marketing ou utilidade (autenticação ainda não é aceita).',
    });
  }

  if (!PADRAO_DO_NOME.test(dados.nome) || dados.nome.length > LIMITES_DO_TEMPLATE.NOME_MAX) {
    problemas.push({
      campo: 'nome',
      mensagem: 'Use só letras minúsculas, números e _ no nome.',
    });
  }

  if (!PADRAO_DO_IDIOMA.test(dados.idioma)) {
    problemas.push({ campo: 'idioma', mensagem: 'Use um idioma da Meta, como pt_BR.' });
  }

  problemas.push(
    ...problemasDoTextoFixo('cabecalho', dados.cabecalho, LIMITES_DO_TEMPLATE.CABECALHO_MAX),
    ...problemasDoCorpo(dados),
    ...problemasDoTextoFixo('rodape', dados.rodape, LIMITES_DO_TEMPLATE.RODAPE_MAX),
    ...problemasDosBotoes(dados.botoes),
  );

  return problemas;
}
