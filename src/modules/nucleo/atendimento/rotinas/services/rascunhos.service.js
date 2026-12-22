/**
 * @file O fluxo da rotina no canvas, o rascunho e a publicação (S3-E01, S3-E02, S3-E04): prévia do
 * fluxo, conversão do texto em fluxo, salvar e descartar o rascunho e publicar. O rascunho não
 * muda o que o bot executa; só o publicar troca a rotina em vigor, depois de revalidar o fluxo e
 * conferir a configuração como ficaria.
 * @layer service
 */
import { AppError, erroDeValidacao } from '#core/errors/app-error.js';
import {
  conferirCandidato,
  exigirConferenciaLimpa,
} from '#modules/nucleo/atendimento/testes-do-bot/services/conferencia.service.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  apagarRascunho,
  buscarRascunho,
  buscarRascunhoNaTransacao,
  gravarRascunho,
} from '../adapters/rascunhos.repository.js';
import {
  atualizarRotina,
  buscarRotina,
  buscarRotinaNaTransacao,
  comTransacaoDasRotinas,
  registrarVersao,
  tituloEmUso,
} from '../adapters/rotinas.repository.js';
import { ACOES_DA_VERSAO, CONFLITOS_DA_ROTINA } from '../constants.js';
import { obterCatalogoDoFluxo } from '../fluxo/catalogo-do-fluxo.service.js';
import { converterRotinaEmGrafo } from '../fluxo/conversao.service.js';
import { grafoEmTexto } from '../fluxo/grafo-em-texto.js';
import { validarGrafo } from '../fluxo/validador.js';
import { lerInterativas, semCodigo } from '../interativas.js';
import { criarRotinaSchema } from '../schemas/rotinas.schema.js';
import { conflito, conteudoParaGravar, naoEncontrada, paraResposta } from './rotinas.service.js';

/**
 * Regras (S3-E04):
 *
 * - Um rascunho por rotina. `revisao` é a trava otimista dele (0 = ainda não há); `versaoBase` é a
 *   versão da rotina de onde ele partiu e não muda ao salvar de novo: se a rotina mudou por fora,
 *   o rascunho fica `desatualizado` e não publica (descartar e refazer).
 * - Com fluxo, o texto é derivado dele aqui; o título é o do rascunho anterior ou o da rotina.
 *   Texto sem fluxo passa pelas mesmas regras de criar rotina.
 * - Publicar não liga nem desliga a rotina.
 *
 * @typedef {import('../adapters/rotinas.repository.js').LinhaDaRotina} LinhaDaRotina
 * @typedef {import('../adapters/rotinas.repository.js').ConteudoDaRotina} ConteudoDaRotina
 * @typedef {import('../adapters/rascunhos.repository.js').LinhaDoRascunho} LinhaDoRascunho
 * @typedef {import('../fluxo/catalogo-do-fluxo.service.js').CatalogoDoFluxo} CatalogoDoFluxo
 */

const CODIGO_FLUXO_INVALIDO = 'FLUXO_INVALIDO';

/** @param {object[]} erros */
function fluxoInvalido(erros) {
  return new AppError({
    statusCode: HTTP_STATUS.BAD_REQUEST,
    code: ERROR_CODES.VALIDATION_ERROR,
    message: 'O fluxo tem erros. Corrija os blocos destacados.',
    details: { codigo: CODIGO_FLUXO_INVALIDO, erros },
  });
}

/** @param {object[]} pendencias */
function fluxoIncompleto(pendencias) {
  return new AppError({
    statusCode: HTTP_STATUS.CONFLICT,
    code: ERROR_CODES.RESOURCE_CONFLICT,
    message: 'Falta completar o fluxo antes de publicar.',
    details: { codigo: CONFLITOS_DA_ROTINA.FLUXO_INCOMPLETO, pendencias },
  });
}

const rascunhoDesatualizado = () =>
  conflito(
    CONFLITOS_DA_ROTINA.RASCUNHO_DESATUALIZADO,
    'Este rascunho foi salvo ou descartado em outro lugar. Recarregue para ver o atual',
  );

/**
 * @param {string} tenantId
 * @param {string} id
 */
async function exigirRotina(tenantId, id) {
  const linha = await buscarRotina(tenantId, id);

  if (!linha) {
    throw naoEncontrada();
  }

  return linha;
}

/**
 * O rascunho como a rota devolve. Com fluxo, `pendencias` traz o que impede publicar hoje (inclui
 * o erro de algo que sumiu do catálogo depois de salvo).
 *
 * @param {LinhaDoRascunho} linha
 * @param {{ versao: number, catalogo: CatalogoDoFluxo | null }} contexto
 */
function rascunhoNaResposta(linha, { versao, catalogo }) {
  const validado = linha.grafo && catalogo ? validarGrafo(linha.grafo, catalogo) : null;

  return {
    grafo: linha.grafo ?? null,
    conteudo: linha.conteudo,
    versaoBase: linha.versaoBase,
    revisao: linha.revisao,
    desatualizado: linha.versaoBase !== versao,
    pendencias: validado ? [...validado.erros, ...validado.pendencias] : [],
    avisos: validado?.avisos ?? [],
    atualizadoEm: linha.atualizadoEm,
    atualizadoPor: linha.atualizadoPorId
      ? { id: linha.atualizadoPorId, nome: linha.atualizadoPorNome ?? null }
      : null,
  };
}

const versaoDesatualizada = () =>
  conflito(
    CONFLITOS_DA_ROTINA.VERSAO_DESATUALIZADA,
    'A rotina mudou depois que este rascunho começou. Descarte o rascunho e refaça a mudança',
  );

/** @param {string} tenantId */
export function obterCatalogoParaOCanvas(tenantId) {
  return obterCatalogoDoFluxo(tenantId);
}

/**
 * O que o fluxo viraria, sem gravar.
 *
 * @param {string} tenantId
 * @param {unknown} grafo
 */
export async function previaDoFluxo(tenantId, grafo) {
  const catalogo = await obterCatalogoDoFluxo(tenantId);
  const validado = validarGrafo(grafo, catalogo);
  const { valido, erros, pendencias, avisos } = validado;
  const conteudo =
    valido && validado.grafo ? grafoEmTexto(validado.grafo, { catalogo }).rotina : null;

  return { valido, erros, pendencias, avisos, conteudo };
}

/**
 * Converte em fluxo o texto do rascunho, se houver, ou o da rotina em vigor. Não grava.
 *
 * @param {{ tenantId: string, usuarioId: string }} autor
 * @param {string} id
 * @param {'ia' | 'simples'} modo
 */
export async function converterRotina(autor, id, modo) {
  const [linha, rascunho] = await Promise.all([
    exigirRotina(autor.tenantId, id),
    buscarRascunho(autor.tenantId, id),
  ]);
  const rotina = rascunho
    ? { ...rascunho.conteudo, interativas: lerInterativas(rascunho.conteudo.interativas) }
    : paraResposta(linha);

  return converterRotinaEmGrafo(autor, { rotina: /** @type {any} */ (rotina), modo });
}

/**
 * GET: a rotina em vigor, o fluxo publicado e o rascunho.
 *
 * @param {string} tenantId
 * @param {string} id
 */
export async function obterRascunho(tenantId, id) {
  const [linha, rascunho] = await Promise.all([
    exigirRotina(tenantId, id),
    buscarRascunho(tenantId, id),
  ]);
  const catalogo = rascunho?.grafo ? await obterCatalogoDoFluxo(tenantId) : null;

  return {
    rotina: paraResposta(linha),
    publicado: { grafo: linha.grafo ?? null },
    rascunho: rascunho ? rascunhoNaResposta(rascunho, { versao: linha.versao, catalogo }) : null,
  };
}

/**
 * O que gravar no rascunho. Com fluxo: valida (erro não salva; pendência salva) e deriva o texto.
 *
 * @param {{ grafo?: unknown, conteudo?: ConteudoDaRotina }} pedido
 * @param {CatalogoDoFluxo | null} catalogo
 */
function lerPedidoDoRascunho({ grafo, conteudo }, catalogo) {
  if (!catalogo) {
    return {
      grafo: null,
      conteudo: conteudoParaGravar(/** @type {ConteudoDaRotina} */ (conteudo)),
    };
  }

  const validado = validarGrafo(grafo, catalogo);

  if (!validado.valido || !validado.grafo) {
    throw fluxoInvalido(validado.erros);
  }

  return { grafo: validado.grafo, conteudo: grafoEmTexto(validado.grafo, { catalogo }).rotina };
}

/**
 * PUT: salva o rascunho com a revisão lida. Ao criar, `versaoLida` (a rotina que a tela mostrou)
 * tem de ser a em vigor: sem isso, o rascunho nasceria sobre uma mudança que a pessoa não viu.
 *
 * @param {string} tenantId
 * @param {string} id
 * @param {{ grafo?: unknown, conteudo?: ConteudoDaRotina, revisao: number,
 *   versaoLida?: number, usuarioId: string | null }} pedido
 */
export async function salvarRascunho(tenantId, id, pedido) {
  const catalogo = pedido.grafo === undefined ? null : await obterCatalogoDoFluxo(tenantId);
  const novo = lerPedidoDoRascunho(pedido, catalogo);

  const { rascunho, versao } = await comTransacaoDasRotinas(tenantId, async (tx) => {
    const rotina = await buscarRotinaNaTransacao(tx, tenantId, id);

    if (!rotina) {
      throw naoEncontrada();
    }

    const atual = await buscarRascunhoNaTransacao(tx, tenantId, id);

    if ((atual?.revisao ?? 0) !== pedido.revisao) {
      throw rascunhoDesatualizado();
    }

    if (!atual && (pedido.versaoLida ?? rotina.versao) !== rotina.versao) {
      throw versaoDesatualizada();
    }

    const anterior = atual?.conteudo;
    const interativas =
      novo.conteudo.interativas ??
      anterior?.interativas ??
      lerInterativas(rotina.interativas).map(semCodigo);
    const conteudo = {
      ...novo.conteudo,
      ...(novo.grafo ? { titulo: anterior?.titulo ?? rotina.titulo } : {}),
      interativas,
    };

    await gravarRascunho(tx, tenantId, id, {
      conteudo,
      grafo: novo.grafo,
      versaoBase: rotina.versao,
      usuarioId: pedido.usuarioId,
    });

    return {
      rascunho: await buscarRascunhoNaTransacao(tx, tenantId, id),
      versao: rotina.versao,
    };
  });

  return rascunhoNaResposta(/** @type {LinhaDoRascunho} */ (rascunho), { versao, catalogo });
}

/**
 * DELETE: descarta o rascunho (repetir não é erro).
 *
 * @param {string} tenantId
 * @param {string} id
 */
export async function descartarRascunho(tenantId, id) {
  await comTransacaoDasRotinas(tenantId, async (tx) => {
    if (!(await buscarRotinaNaTransacao(tx, tenantId, id))) {
      throw naoEncontrada();
    }

    await apagarRascunho(tx, tenantId, id);
  });

  return { removido: true };
}

/**
 * Rascunho e rotina têm de ser os que a tela leu.
 *
 * @param {LinhaDaRotina | null} rotina
 * @param {LinhaDoRascunho | null} rascunho
 * @param {number} revisao
 */
function exigirPublicavel(rotina, rascunho, revisao) {
  if (!rotina) {
    throw naoEncontrada();
  }

  if (!rascunho || rascunho.revisao !== revisao) {
    throw rascunhoDesatualizado();
  }

  if (rascunho.versaoBase !== rotina.versao) {
    throw versaoDesatualizada();
  }
}

/**
 * O conteúdo que vai para a rotina: com fluxo, derivado de novo contra o catálogo de agora.
 *
 * @param {string} tenantId
 * @param {LinhaDoRascunho} rascunho
 * @returns {Promise<ConteudoDaRotina>}
 */
async function conteudoParaPublicar(tenantId, rascunho) {
  if (!rascunho.grafo) {
    return conteudoParaGravar(rascunho.conteudo);
  }

  const catalogo = await obterCatalogoDoFluxo(tenantId);
  const validado = validarGrafo(rascunho.grafo, catalogo);

  if (!validado.valido || !validado.grafo) {
    throw fluxoInvalido(validado.erros);
  }

  if (!validado.publicavel) {
    throw fluxoIncompleto(validado.pendencias);
  }

  const { titulo } = rascunho.conteudo;
  const derivado = grafoEmTexto(validado.grafo, { titulo, catalogo }).rotina;
  const lido = criarRotinaSchema.safeParse(derivado);

  if (!lido.success) {
    const [issue] = lido.error.issues;

    throw erroDeValidacao(issue.path.join('.') || 'grafo', issue.message);
  }

  return { ...conteudoParaGravar(lido.data), grafo: validado.grafo };
}

/**
 * POST `/publicar`: o rascunho vira a versão em vigor. O fluxo e a conferência são avaliados antes
 * da transação (leem várias tabelas); dentro dela, com a trava, a revisão e a versão são
 * conferidas de novo, então o que se grava é exatamente o que foi conferido.
 *
 * @param {string} tenantId
 * @param {string} id
 * @param {{ revisao: number, confirmarAvisos: boolean, usuarioId: string | null }} pedido
 */
export async function publicarRascunho(tenantId, id, { revisao, confirmarAvisos, usuarioId }) {
  const [salva, rascunho] = await Promise.all([
    buscarRotina(tenantId, id),
    buscarRascunho(tenantId, id),
  ]);

  exigirPublicavel(salva, rascunho, revisao);

  const dados = await conteudoParaPublicar(tenantId, /** @type {LinhaDoRascunho} */ (rascunho));
  const conferencia = exigirConferenciaLimpa(
    await conferirCandidato(tenantId, { rotina: { id, ...dados } }),
    { confirmarAvisos },
  );

  const linha = await comTransacaoDasRotinas(tenantId, async (tx) => {
    const atual = await buscarRotinaNaTransacao(tx, tenantId, id);

    exigirPublicavel(atual, await buscarRascunhoNaTransacao(tx, tenantId, id), revisao);

    if (await tituloEmUso(tx, tenantId, { titulo: dados.titulo, excetoId: id })) {
      throw conflito(
        CONFLITOS_DA_ROTINA.TITULO_REPETIDO,
        'Já existe uma rotina com este título. Escolha outro',
        'titulo',
      );
    }

    const { versao } = /** @type {LinhaDaRotina} */ (atual);

    await atualizarRotina(tx, tenantId, id, { ...dados, versao, usuarioId });

    await registrarVersao(tx, tenantId, {
      rotinaId: id,
      acao: ACOES_DA_VERSAO.PUBLICADA,
      usuarioId,
    });

    await apagarRascunho(tx, tenantId, id);

    return buscarRotinaNaTransacao(tx, tenantId, id);
  });

  return {
    rotina: paraResposta(/** @type {LinhaDaRotina} */ (linha)),
    conferencia,
    precisaRodarTestes: true,
  };
}
