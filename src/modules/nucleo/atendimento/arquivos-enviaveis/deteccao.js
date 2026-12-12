/**
 * @file Funções puras da biblioteca de arquivos enviáveis (S2-D01): o tipo vem dos BYTES do arquivo
 * (número mágico), não do MIME do navegador nem só da extensão; executáveis são recusados com
 * motivo próprio; nome, "quando enviar" e tags são saneados. Nada aqui toca banco nem rede.
 */
import { Buffer } from 'node:buffer';

import { TIPOS_ACEITOS } from '#core/armazenamento/constants.js';
import { conteudoBate, erroDeArquivoRecusado } from '#core/armazenamento/tipos.js';
import { erroDeValidacao } from '#core/errors/app-error.js';

import {
  ASSINATURAS_DE_EXECUTAVEL,
  CODE_POINTS_PROIBIDOS as CP,
  LIMITES_DOS_ARQUIVOS_ENVIAVEIS as LIMITES,
  MENSAGENS_DA_BIBLIOTECA as MENSAGENS,
  MIMES_DA_BIBLIOTECA,
  MOTIVOS_DA_BIBLIOTECA as MOTIVOS,
  TIPOS_DE_ARQUIVO_ENVIAVEL,
} from './constants.js';

const GRUPO_PARA_TIPO = Object.freeze({
  documento: TIPOS_DE_ARQUIVO_ENVIAVEL.DOCUMENTO,
  imagem: TIPOS_DE_ARQUIVO_ENVIAVEL.IMAGEM,
  audio: TIPOS_DE_ARQUIVO_ENVIAVEL.AUDIO,
});

const MARCAS_DE_SCRIPT = Object.freeze(['<script', '<?php', '<html', '<svg']);
const BYTES_DE_CONFERENCIA = 16;

/** Extensões proibidas no nome, mesmo que o conteúdo seja outra coisa. */
const EXTENSOES_PROIBIDAS = Object.freeze(
  new Set([
    'exe',
    'dll',
    'bat',
    'cmd',
    'com',
    'msi',
    'scr',
    'sh',
    'js',
    'vbs',
    'jar',
    'apk',
    'ps1',
  ]),
);

/** @param {Uint8Array} conteudo */
function pareceExecutavel(conteudo) {
  const inicio = Buffer.from(conteudo.subarray(0, BYTES_DE_CONFERENCIA));

  if (
    ASSINATURAS_DE_EXECUTAVEL.some((bytes) =>
      bytes.every((byte, indice) => inicio[indice] === byte),
    )
  ) {
    return true;
  }

  const texto = inicio.toString('latin1').trimStart().toLowerCase();

  return MARCAS_DE_SCRIPT.some((marca) => texto.startsWith(marca));
}

/** @param {string | undefined | null} nome */
function extensaoDoNome(nome) {
  const base =
    String(nome ?? '')
      .split(/[/\\]/)
      .pop() ?? '';
  const ponto = base.lastIndexOf('.');

  return ponto > 0
    ? base
        .slice(ponto + 1)
        .trim()
        .toLowerCase()
    : '';
}

/**
 * O tipo do arquivo pelos bytes. Ordem: vazio, executável, assinatura (entre os tipos da
 * biblioteca), extensão do nome (se houver, tem de ser uma das do tipo; resolve o MP3 contra o
 * AAC, que compartilham o byte de sincronismo) e o teto de tamanho DO TIPO. O MIME que o navegador
 * mandou não entra: o conteúdo manda.
 *
 * @param {Uint8Array} conteudo
 * @param {string | undefined | null} nomeOriginal
 * @returns {{ mime: string, tipo: string, extensao: string }}
 */
export function detectarTipoDoArquivo(conteudo, nomeOriginal) {
  if (!conteudo || conteudo.length === 0) {
    throw erroDeArquivoRecusado('arquivo', MOTIVOS.SEM_CONTEUDO, MENSAGENS.VAZIO);
  }

  const extensao = extensaoDoNome(nomeOriginal);

  if (EXTENSOES_PROIBIDAS.has(extensao) || pareceExecutavel(conteudo)) {
    throw erroDeArquivoRecusado('arquivo', MOTIVOS.EXECUTAVEL, MENSAGENS.EXECUTAVEL);
  }

  const candidatos = MIMES_DA_BIBLIOTECA.filter((mime) =>
    conteudoBate(conteudo, TIPOS_ACEITOS[mime].assinatura),
  );

  if (candidatos.length === 0) {
    throw erroDeArquivoRecusado('arquivo', MOTIVOS.TIPO_NAO_ACEITO, MENSAGENS.TIPO_NAO_ACEITO);
  }

  const escolhido = extensao
    ? candidatos.find((mime) => TIPOS_ACEITOS[mime].extensoes.includes(extensao))
    : candidatos[0];

  if (!escolhido) {
    throw erroDeArquivoRecusado('arquivo', MOTIVOS.EXTENSAO_NAO_BATE, MENSAGENS.EXTENSAO_NAO_BATE);
  }

  const tipo = GRUPO_PARA_TIPO[TIPOS_ACEITOS[escolhido].grupo];

  if (conteudo.length > LIMITES.TAMANHO_POR_TIPO_BYTES[tipo]) {
    throw erroDeArquivoRecusado('arquivo', MOTIVOS.ACIMA_DO_LIMITE, MENSAGENS.ACIMA_DO_LIMITE);
  }

  return { mime: escolhido, tipo, extensao: TIPOS_ACEITOS[escolhido].extensoes[0] };
}

/**
 * Caractere de controle, de formatação invisível (inclui a inversão de direção) ou proibido em
 * nome de arquivo, e as marcas `<` e `>` (o texto vai ao prompt entre delimitadores).
 *
 * @param {string} caractere
 */
function proibido(caractere) {
  const codigo = /** @type {number} */ (caractere.codePointAt(0));

  const entre = (/** @type {readonly number[]} */ [de, ate]) => codigo >= de && codigo <= ate;

  return (
    codigo <= CP.ATE_CONTROLE_C0 ||
    (codigo >= CP.DE_C1 && codigo <= CP.ATE_C1) ||
    entre(CP.INVISIVEIS) ||
    entre(CP.DIRECAO) ||
    entre(CP.ISOLAMENTO) ||
    codigo === CP.BOM ||
    '<>:"|?*'.includes(caractere)
  );
}

/**
 * Texto de uma linha: NFC, sem controle, sem `<` `>`, espaços colapsados, cortado em `max`.
 *
 * @param {unknown} valor
 * @param {number} max
 */
export function limparTexto(valor, max) {
  return String(valor ?? '')
    .normalize('NFC')
    .replace(/./gsu, (caractere) => (proibido(caractere) ? ' ' : caractere))
    .replace(/\s+/gu, ' ')
    .trim()
    .slice(0, max)
    .trim();
}

/**
 * O nome de exibição: o digitado pelo dono, ou o do arquivo sem caminho e sem extensão.
 *
 * @param {unknown} digitado
 * @param {string | undefined | null} nomeOriginal
 */
export function nomeDeExibicao(digitado, nomeOriginal) {
  const base =
    String(nomeOriginal ?? '')
      .split(/[/\\]/)
      .pop() ?? '';
  const ponto = base.lastIndexOf('.');
  const semExtensao = ponto > 0 ? base.slice(0, ponto) : base;
  const nome =
    limparTexto(digitado, LIMITES.NOME_MAXIMO) || limparTexto(semExtensao, LIMITES.NOME_MAXIMO);

  if (!nome) {
    throw erroDeValidacao('nome', 'Dê um nome ao arquivo');
  }

  return nome;
}

/**
 * Nome do arquivo para o WhatsApp (documento): o nome de exibição com a extensão do tipo.
 *
 * @param {string} nome
 * @param {string} mime
 */
export function nomeParaOEnvio(nome, mime) {
  const extensao = TIPOS_ACEITOS[mime]?.extensoes[0];

  if (!extensao) {
    return nome;
  }

  return nome.toLowerCase().endsWith(`.${extensao}`) ? nome : `${nome}.${extensao}`;
}

/**
 * O "quando enviar": obrigatório, de uma frase.
 *
 * @param {unknown} valor
 */
export function quandoEnviarValido(valor) {
  const texto = limparTexto(valor, LIMITES.QUANDO_MAXIMO);

  if (texto.length < LIMITES.QUANDO_MINIMO) {
    throw erroDeValidacao('quandoEnviar', MENSAGENS.QUANDO_OBRIGATORIO);
  }

  return texto;
}

/**
 * Tags opcionais: lista ou texto separado por vírgula; minúsculas, sem repetição, até o limite.
 *
 * @param {unknown} valor
 * @returns {string[]}
 */
export function tagsValidas(valor) {
  const lista = Array.isArray(valor) ? valor : String(valor ?? '').split(',');
  const tags = [
    ...new Set(
      lista
        .map((tag) => limparTexto(tag, LIMITES.TAG_MAXIMA).toLowerCase())
        .filter((tag) => tag.length > 0),
    ),
  ];

  if (tags.length > LIMITES.TAGS_MAXIMAS) {
    throw erroDeValidacao('tags', `Use no máximo ${LIMITES.TAGS_MAXIMAS} etiquetas`);
  }

  return tags;
}
