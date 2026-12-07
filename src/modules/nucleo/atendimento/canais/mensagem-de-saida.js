/**
 * @file Formato da mensagem de saída do C9 e a validação pura dela (sem rede nem banco), comum a
 * todos os adaptadores de canal.
 */
import {
  CAPACIDADE_DO_TIPO,
  SUBTIPOS_DE_BOTAO_DE_TEMPLATE,
  TIPOS_DE_MIDIA_DE_SAIDA,
  TIPOS_DE_SAIDA,
} from './constants.js';
import { erroDoCanal } from './erro-do-canal.js';

/**
 * Mensagem de saída (C9). O adaptador não monta texto, não resolve variável e
 * não lê o CRM: tudo chega pronto. Mídia sempre por `arquivoId` do C5.
 *
 * @typedef {'imagem' | 'audio' | 'video' | 'documento'} TipoDeMidia
 * @typedef {(
 *   | { tipo: 'texto', texto: string, previaDeLink?: boolean }
 *   | { tipo: 'botoes', texto: string, cabecalho?: string, rodape?: string,
 *       botoes: { id: string, titulo: string }[] }
 *   | { tipo: 'lista', texto: string, cabecalho?: string, rodape?: string,
 *       rotuloDoBotao: string,
 *       secoes: { titulo?: string, itens: { id: string, titulo: string, descricao?: string }[] }[] }
 *   | { tipo: 'midia', midia: TipoDeMidia, arquivoId: string,
 *       legenda?: string, nomeDoArquivo?: string }
 *   | { tipo: 'template', nome: string, idioma: string,
 *       componentes: {
 *         cabecalho?: { tipo: 'texto', valor: string }
 *           | { tipo: 'midia', midia: 'imagem' | 'video' | 'documento', arquivoId: string },
 *         corpo?: string[],
 *         botoes?: { indice: number, valor: string, subType?: 'url' | 'quick_reply' }[],
 *       } }
 * ) & { respondendoA?: string }} MensagemDeSaida
 *
 * @typedef {import('./whatsapp.canal.js').Capacidades} Capacidades
 * @typedef {import('./whatsapp.canal.js').Limites} Limites
 */

const TIPOS_CONHECIDOS = Object.freeze(Object.values(TIPOS_DE_SAIDA));
const MIDIAS_CONHECIDAS = Object.freeze(Object.values(TIPOS_DE_MIDIA_DE_SAIDA));
const MIDIAS_DO_CABECALHO = Object.freeze([
  TIPOS_DE_MIDIA_DE_SAIDA.IMAGEM,
  TIPOS_DE_MIDIA_DE_SAIDA.VIDEO,
  TIPOS_DE_MIDIA_DE_SAIDA.DOCUMENTO,
]);
const TIPOS_DO_CABECALHO = Object.freeze({ TEXTO: 'texto', MIDIA: 'midia' });

/** @param {string} campo */
const invalida = (campo) => erroDoCanal('mensagem_invalida', { campo });

/** @param {unknown} valor */
const ehObjeto = (valor) => typeof valor === 'object' && valor !== null && !Array.isArray(valor);

/**
 * Texto obrigatório: string com algo além de espaço, até `max` caracteres.
 *
 * @param {unknown} valor
 * @param {number} max
 * @param {string} campo
 */
function exigirTexto(valor, max, campo) {
  if (typeof valor !== 'string' || valor.trim().length === 0 || valor.length > max) {
    throw invalida(campo);
  }
}

/**
 * Texto opcional: ausente ou como `exigirTexto`.
 *
 * @param {unknown} valor
 * @param {number} max
 * @param {string} campo
 */
function textoOpcional(valor, max, campo) {
  if (valor !== undefined) {
    exigirTexto(valor, max, campo);
  }
}

/**
 * Lista de ids sem repetição (a Meta recusa id repetido em botões e listas).
 *
 * @param {string[]} ids
 * @param {string} campo
 */
function exigirIdsUnicos(ids, campo) {
  if (new Set(ids).size !== ids.length) {
    throw invalida(campo);
  }
}

/**
 * Cabeçalho, corpo e rodapé das mensagens interativas.
 *
 * @param {Record<string, unknown>} mensagem
 * @param {Limites & Record<string, any>} limites
 */
function validarPartesInterativas(mensagem, limites) {
  exigirTexto(mensagem.texto, limites.corpoInterativoMax, 'texto');
  textoOpcional(mensagem.cabecalho, limites.cabecalhoMax, 'cabecalho');
  textoOpcional(mensagem.rodape, limites.rodapeMax, 'rodape');
}

/**
 * @param {Record<string, unknown>} mensagem
 * @param {Limites & Record<string, any>} limites
 */
function validarTexto(mensagem, limites) {
  exigirTexto(mensagem.texto, limites.textoMax, 'texto');

  if (mensagem.previaDeLink !== undefined && typeof mensagem.previaDeLink !== 'boolean') {
    throw invalida('previaDeLink');
  }
}

/**
 * @param {Record<string, unknown>} mensagem
 * @param {Limites & Record<string, any>} limites
 */
function validarBotoes(mensagem, limites) {
  validarPartesInterativas(mensagem, limites);

  const { botoes } = mensagem;

  if (!Array.isArray(botoes) || botoes.length === 0 || botoes.length > limites.botoesMax) {
    throw invalida('botoes');
  }

  botoes.forEach((botao, indice) => {
    if (!ehObjeto(botao)) {
      throw invalida(`botoes.${indice}`);
    }

    exigirTexto(botao.id, limites.idBotaoMax, `botoes.${indice}.id`);
    exigirTexto(botao.titulo, limites.tituloBotaoMax, `botoes.${indice}.titulo`);
  });

  exigirIdsUnicos(
    botoes.map((botao) => botao.id),
    'botoes',
  );
}

/**
 * @param {unknown} secao
 * @param {number} indice
 * @param {{ limites: Limites & Record<string, any>, varias: boolean }} contexto
 *   `varias`: com mais de uma seção, a Meta exige título em cada uma
 */
function validarSecao(secao, indice, { limites, varias }) {
  const campo = `secoes.${indice}`;

  if (!ehObjeto(secao)) {
    throw invalida(campo);
  }

  const { titulo, itens } = /** @type {Record<string, unknown>} */ (secao);

  if (varias) {
    exigirTexto(titulo, limites.tituloSecaoMax, `${campo}.titulo`);
  } else {
    textoOpcional(titulo, limites.tituloSecaoMax, `${campo}.titulo`);
  }

  if (!Array.isArray(itens) || itens.length === 0) {
    throw invalida(`${campo}.itens`);
  }

  itens.forEach((item, posicao) => {
    const campoDoItem = `${campo}.itens.${posicao}`;

    if (!ehObjeto(item)) {
      throw invalida(campoDoItem);
    }

    exigirTexto(item.id, limites.idItemMax, `${campoDoItem}.id`);
    exigirTexto(item.titulo, limites.tituloItemMax, `${campoDoItem}.titulo`);
    textoOpcional(item.descricao, limites.descricaoItemMax, `${campoDoItem}.descricao`);
  });

  return /** @type {{ id: string }[]} */ (itens);
}

/**
 * @param {Record<string, unknown>} mensagem
 * @param {Limites & Record<string, any>} limites
 */
function validarLista(mensagem, limites) {
  validarPartesInterativas(mensagem, limites);
  exigirTexto(mensagem.rotuloDoBotao, limites.rotuloDoBotaoListaMax, 'rotuloDoBotao');

  const { secoes } = mensagem;

  if (!Array.isArray(secoes) || secoes.length === 0 || secoes.length > limites.secoesListaMax) {
    throw invalida('secoes');
  }

  const varias = secoes.length > 1;
  const itens = secoes.flatMap((secao, indice) => validarSecao(secao, indice, { limites, varias }));

  if (itens.length > limites.itensListaMax) {
    throw invalida('secoes.itens');
  }

  exigirIdsUnicos(
    itens.map((item) => item.id),
    'secoes.itens',
  );
}

/**
 * @param {unknown} arquivoId
 * @param {string} campo
 */
function exigirIdentificador(arquivoId, campo) {
  if (typeof arquivoId !== 'string' || arquivoId.trim().length === 0) {
    throw invalida(campo);
  }
}

/**
 * @param {Record<string, unknown>} mensagem
 * @param {Limites & Record<string, any>} limites
 */
function validarMidia(mensagem, limites) {
  const { midia } = mensagem;

  if (!MIDIAS_CONHECIDAS.includes(/** @type {string} */ (midia))) {
    throw invalida('midia');
  }

  exigirIdentificador(mensagem.arquivoId, 'arquivoId');

  if (mensagem.legenda !== undefined && midia === TIPOS_DE_MIDIA_DE_SAIDA.AUDIO) {
    throw invalida('legenda');
  }

  textoOpcional(mensagem.legenda, limites.legendaMax, 'legenda');

  if (mensagem.nomeDoArquivo !== undefined && midia !== TIPOS_DE_MIDIA_DE_SAIDA.DOCUMENTO) {
    throw invalida('nomeDoArquivo');
  }

  textoOpcional(mensagem.nomeDoArquivo, limites.nomeDoArquivoMax, 'nomeDoArquivo');
}

/**
 * @param {unknown} cabecalho
 * @param {Limites & Record<string, any>} limites
 */
function validarCabecalhoDoTemplate(cabecalho, limites) {
  if (!ehObjeto(cabecalho)) {
    throw invalida('componentes.cabecalho');
  }

  const { tipo, valor, midia, arquivoId } = /** @type {Record<string, unknown>} */ (cabecalho);

  if (tipo === TIPOS_DO_CABECALHO.TEXTO) {
    exigirTexto(valor, limites.cabecalhoMax, 'componentes.cabecalho.valor');

    return;
  }

  if (
    tipo !== TIPOS_DO_CABECALHO.MIDIA ||
    !MIDIAS_DO_CABECALHO.includes(/** @type {any} */ (midia))
  ) {
    throw invalida('componentes.cabecalho');
  }

  exigirIdentificador(arquivoId, 'componentes.cabecalho.arquivoId');
}

/**
 * @param {Record<string, unknown>} mensagem
 * @param {Limites & Record<string, any>} limites
 */
function validarTemplate(mensagem, limites) {
  exigirTexto(mensagem.nome, limites.textoMax, 'nome');
  exigirTexto(mensagem.idioma, limites.textoMax, 'idioma');

  if (!ehObjeto(mensagem.componentes)) {
    throw invalida('componentes');
  }

  const { cabecalho, corpo, botoes } = /** @type {Record<string, unknown>} */ (
    mensagem.componentes
  );

  if (cabecalho !== undefined) {
    validarCabecalhoDoTemplate(cabecalho, limites);
  }

  if (corpo !== undefined) {
    if (!Array.isArray(corpo)) {
      throw invalida('componentes.corpo');
    }

    corpo.forEach((valor, indice) =>
      exigirTexto(valor, limites.textoMax, `componentes.corpo.${indice}`),
    );
  }

  if (botoes !== undefined) {
    validarBotoesDoTemplate(botoes, limites);
  }
}

/**
 * @param {unknown} botoes
 * @param {Limites & Record<string, any>} limites
 */
function validarBotoesDoTemplate(botoes, limites) {
  if (!Array.isArray(botoes)) {
    throw invalida('componentes.botoes');
  }

  botoes.forEach((botao, posicao) => {
    const campo = `componentes.botoes.${posicao}`;

    if (
      !ehObjeto(botao) ||
      !Number.isInteger(botao.indice) ||
      botao.indice < 0 ||
      botao.indice > limites.indiceBotaoTemplateMax
    ) {
      throw invalida(campo);
    }

    exigirTexto(botao.valor, limites.textoMax, `${campo}.valor`);

    if (
      botao.subType !== undefined &&
      !Object.values(SUBTIPOS_DE_BOTAO_DE_TEMPLATE).includes(botao.subType)
    ) {
      throw invalida(`${campo}.subType`);
    }
  });

  exigirIdsUnicos(
    botoes.map((botao) => String(botao.indice)),
    'componentes.botoes',
  );
}

const VALIDADORES = Object.freeze({
  [TIPOS_DE_SAIDA.TEXTO]: validarTexto,
  [TIPOS_DE_SAIDA.BOTOES]: validarBotoes,
  [TIPOS_DE_SAIDA.LISTA]: validarLista,
  [TIPOS_DE_SAIDA.MIDIA]: validarMidia,
  [TIPOS_DE_SAIDA.TEMPLATE]: validarTemplate,
});

/**
 * Validação pura da mensagem para um canal: sem rede, sem banco. Tipo
 * desconhecido ou campo fora do formato/limite → `mensagem_invalida` (com o
 * `campo`); tipo que o canal não tem nas `capacidades` → `nao_suportado`.
 *
 * @param {unknown} mensagem
 * @param {{ capacidades: Readonly<Capacidades>, limites: Readonly<Limites> }} canal
 * @throws {import('./erro-do-canal.js').ErroDoCanal}
 */
export function validarMensagem(mensagem, { capacidades, limites }) {
  if (!ehObjeto(mensagem)) {
    throw invalida('mensagem');
  }

  const dados = /** @type {Record<string, unknown>} */ (mensagem);
  const { tipo } = dados;

  if (!TIPOS_CONHECIDOS.includes(/** @type {string} */ (tipo))) {
    throw invalida('tipo');
  }

  const capacidade = CAPACIDADE_DO_TIPO[/** @type {string} */ (tipo)];

  if (capacidade && !capacidades[/** @type {keyof Capacidades} */ (capacidade)]) {
    throw erroDoCanal('nao_suportado', { campo: 'tipo' });
  }

  if (dados.respondendoA !== undefined) {
    exigirIdentificador(dados.respondendoA, 'respondendoA');
  }

  VALIDADORES[/** @type {string} */ (tipo)](dados, /** @type {any} */ (limites));
}

/**
 * Confere o arquivo da mídia contra os `limites` do canal (MIME e tamanho).
 * Pura: quem chama já leu o arquivo do C5. Fora da lista → `midia_invalida`.
 *
 * @param {TipoDeMidia} midia
 * @param {{ mime: string, tamanho: number }} arquivo
 * @param {Readonly<Limites>} limites
 * @throws {import('./erro-do-canal.js').ErroDoCanal}
 */
export function conferirArquivoDaMidia(midia, { mime, tamanho }, limites) {
  const mimes = limites.mimesSaida[midia] ?? [];

  if (!mimes.includes(mime)) {
    throw erroDoCanal('midia_invalida', { campo: 'mime' });
  }

  if (!Number.isFinite(tamanho) || tamanho <= 0 || tamanho > limites.midiaMaxBytes[midia]) {
    throw erroDoCanal('midia_invalida', { campo: 'tamanho' });
  }
}
