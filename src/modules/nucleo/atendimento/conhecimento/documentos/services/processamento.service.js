/**
 * @file SERVICE: o job do documento da base de conhecimento (S2-C01): lê o original no C5,
 * extrai o texto, divide em trechos, gera os embeddings em lotes (com nova tentativa e espera
 * crescente) e troca os trechos de uma vez. Idempotente por documento e versão.
 */
import { setTimeout as esperar } from 'node:timers/promises';

import { AppError } from '#core/errors/app-error.js';
import { invalidarConhecimentoDoTenant } from '#modules/nucleo/atendimento/conhecimento/busca-hibrida/busca-hibrida.publico.js';
import { gerarEmbeddingsIA } from '#modules/nucleo/atendimento/services/ia.service.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { ErroDeLeitura, lerOriginal } from '../adapters/arquivo-do-documento.adapter.js';
import {
  buscarDocumento,
  gravarTrechos,
  marcarErro,
  marcarProcessando,
} from '../adapters/documentos.repository.js';
import {
  EMBEDDINGS,
  ESTADOS_DO_DOCUMENTO,
  LIMITES_DOS_DOCUMENTOS,
  MOTIVOS_DE_ERRO,
} from '../constants.js';
import { dividirEmTrechos } from '../divisao.js';
import { ErroDeExtracao, extrairTexto } from '../extracao/index.js';
import { extrairPdfIsolado } from '../extracao/pdf-isolado.js';

/**
 * Regras do job (fila `atendimento-conhecimento-documentos`, ator `sistema`):
 *
 * - Documento apagado, ou com outra versão (reprocessado depois): `obsoleto`, sem gravar.
 *   Documento já `pronto` nesta versão: `ja_processado` (job repetido não refaz nem cobra).
 * - Falha definitiva (arquivo corrompido, protegido, vazio, grande demais, IA não configurada
 *   ou bloqueada pelo teto, original sumido): o documento fica `erro` com o motivo, os trechos
 *   saem e o job termina **sem lançar**, para não ocupar a fila com tentativas inúteis.
 * - Falha transitória (rede, 429, 5xx do provedor ou do armazenamento) e erro inesperado:
 *   cada lote de embeddings já tenta de novo com espera crescente; se ainda falhar, o job
 *   relança para o BullMQ repetir. Na última tentativa vira `erro` (`falha_na_ia` ou
 *   `falha_interna`) e não relança.
 * - O PDF é extraído num processo à parte, com prazo e teto de memória: PDF-bomba vira `muito_grande`.
 * - O custo de cada lote vai para o C6 no ponto único (`gerarEmbeddingsIA`), por tenant.
 * - Log só com ids, contagens e códigos: nunca nome do documento nem texto.
 *
 * @typedef {{ resultado: 'pronto' | 'erro' | 'obsoleto' | 'ja_processado', motivo?: string,
 *   trechos?: number, tokens?: number }} RelatorioDoJob
 * @typedef {import('#modules/nucleo/atendimento/services/ia.service.js').ProvedorDeEmbeddings} ProvedorDeEmbeddings
 * @typedef {{ tentativaFinal?: boolean, config?: object, provedor?: ProvedorDeEmbeddings,
 *   dormir?: (ms: number) => Promise<unknown> }} OpcoesDoJob
 */

/** Falha definitiva do job, com o motivo gravado no documento. */
class FalhaDefinitiva extends Error {
  /** @param {string} motivo */
  constructor(motivo) {
    super(`documento: ${motivo}`);
    this.name = 'FalhaDefinitiva';
    this.motivo = motivo;
  }
}

/** @param {unknown} erro */
function codigoDoErro(erro) {
  const { name, codigo, motivo } =
    /** @type {{ name?: string, codigo?: string, motivo?: string }} */ (erro ?? {});

  return [name, codigo ?? motivo].filter(Boolean).join('/') || 'erro';
}

/** @param {unknown} erro */
const transitorioDaIA = (erro) =>
  /** @type {{ name?: string, transitorio?: boolean }} */ (erro)?.name === 'ErroDaIA' &&
  /** @type {{ transitorio?: boolean }} */ (erro).transitorio === true;

/**
 * Traduz o erro de um passo em falha definitiva quando não adianta tentar de novo.
 *
 * @param {unknown} erro
 * @returns {never}
 */
function relancar(erro) {
  if (erro instanceof ErroDeExtracao) {
    throw new FalhaDefinitiva(erro.motivo);
  }

  if (erro instanceof ErroDeLeitura && !erro.transitorio) {
    throw new FalhaDefinitiva(MOTIVOS_DE_ERRO.ARQUIVO_INDISPONIVEL);
  }

  // 503 do ponto único: sem modelo, sem chave ou modelo fora da tabela.
  if (erro instanceof AppError && erro.statusCode === HTTP_STATUS.SERVICE_UNAVAILABLE) {
    throw new FalhaDefinitiva(MOTIVOS_DE_ERRO.IA_NAO_CONFIGURADA);
  }

  if (/** @type {{ name?: string }} */ (erro)?.name === 'ErroDaIA' && !transitorioDaIA(erro)) {
    throw new FalhaDefinitiva(MOTIVOS_DE_ERRO.FALHA_NA_IA);
  }

  throw erro;
}

/**
 * Um lote, com até `TENTATIVAS_POR_LOTE` tentativas para falha transitória (espera crescente).
 *
 * @param {string} tenantId
 * @param {string[]} textos
 * @param {OpcoesDoJob} opcoes
 */
async function embeddingsDoLote(tenantId, textos, { config, provedor, dormir = esperar }) {
  for (let tentativa = 1; ; tentativa += 1) {
    try {
      const resposta = await gerarEmbeddingsIA(
        { tenantId, textos },
        { config: /** @type {any} */ (config), ...(provedor ? { provedor } : {}) },
      );

      if (resposta.semIA) {
        throw new FalhaDefinitiva(MOTIVOS_DE_ERRO.IA_BLOQUEADA);
      }

      return resposta;
    } catch (erro) {
      if (!transitorioDaIA(erro) || tentativa >= EMBEDDINGS.TENTATIVAS_POR_LOTE) {
        throw erro;
      }

      await dormir(EMBEDDINGS.ESPERA_INICIAL_MS * EMBEDDINGS.FATOR_DA_ESPERA ** (tentativa - 1));
    }
  }
}

/**
 * Embeddings de todos os trechos, em lotes de `EMBEDDINGS.LOTE`.
 *
 * @param {string} tenantId
 * @param {import('../divisao.js').Trecho[]} trechos
 * @param {OpcoesDoJob} opcoes
 */
async function embeddingsDosTrechos(tenantId, trechos, opcoes) {
  /** @type {number[][]} */
  const vetores = [];
  let tokens = 0;

  for (let inicio = 0; inicio < trechos.length; inicio += EMBEDDINGS.LOTE) {
    const lote = trechos.slice(inicio, inicio + EMBEDDINGS.LOTE).map(({ texto }) => texto);
    const resposta = await embeddingsDoLote(tenantId, lote, opcoes);

    vetores.push(...resposta.vetores);
    tokens += resposta.tokens;
  }

  return { vetores, tokens };
}

/**
 * Os passos do processamento; lança `FalhaDefinitiva` ou o erro transitório.
 *
 * @param {{ tenantId: string, documentoId: string, versao: number, tipo: string,
 *   arquivoId: string }} alvo
 * @param {OpcoesDoJob} opcoes
 */
async function processar({ tenantId, documentoId, versao, tipo, arquivoId }, opcoes) {
  let conteudo;
  let extraido;

  try {
    conteudo = await lerOriginal({ tenantId, arquivoId });

    extraido =
      tipo === 'pdf'
        ? await extrairPdfIsolado(conteudo)
        : await extrairTexto({ tipo: /** @type {'docx' | 'txt'} */ (tipo), conteudo });
  } catch (erro) {
    relancar(erro);
  }

  const trechos = dividirEmTrechos(extraido.blocos);

  if (trechos.length === 0) {
    throw new FalhaDefinitiva(MOTIVOS_DE_ERRO.SEM_TEXTO);
  }

  if (trechos.length > LIMITES_DOS_DOCUMENTOS.TRECHOS_MAXIMOS) {
    throw new FalhaDefinitiva(MOTIVOS_DE_ERRO.MUITO_GRANDE);
  }

  let embeddings;

  try {
    embeddings = await embeddingsDosTrechos(tenantId, trechos, opcoes);
  } catch (erro) {
    if (erro instanceof FalhaDefinitiva) {
      throw erro;
    }

    relancar(erro);
  }

  const gravou = await gravarTrechos(tenantId, documentoId, {
    versao,
    paginas: extraido.paginas,
    totalTokens: embeddings.tokens,
    trechos: trechos.map((trecho, indice) => ({
      ...trecho,
      embedding: embeddings.vetores[indice],
    })),
  });

  // A busca híbrida (S2-C03) guarda "o tenant tem documento?": o novo entra já na próxima rodada.
  if (gravou) {
    await invalidarConhecimentoDoTenant(tenantId);
  }

  return { gravou, trechos: trechos.length, tokens: embeddings.tokens };
}

/**
 * Processa uma versão de um documento (job da fila).
 *
 * @param {{ tenantId: string, documentoId: string, versao: number }} dados
 * @param {OpcoesDoJob} [opcoes]
 * @returns {Promise<RelatorioDoJob>}
 */
export async function processarDocumento({ tenantId, documentoId, versao }, opcoes = {}) {
  const documento = await buscarDocumento(tenantId, documentoId);

  if (!documento || documento.versao !== versao || !documento.arquivoId) {
    if (documento && documento.versao === versao && !documento.arquivoId) {
      await marcarErro(tenantId, documentoId, versao, MOTIVOS_DE_ERRO.ARQUIVO_INDISPONIVEL);

      return { resultado: 'erro', motivo: MOTIVOS_DE_ERRO.ARQUIVO_INDISPONIVEL };
    }

    return { resultado: 'obsoleto' };
  }

  if (documento.estado === ESTADOS_DO_DOCUMENTO.PRONTO) {
    return { resultado: 'ja_processado' };
  }

  if (!(await marcarProcessando(tenantId, documentoId, versao))) {
    return { resultado: 'obsoleto' };
  }

  try {
    const { gravou, trechos, tokens } = await processar(
      { tenantId, documentoId, versao, tipo: documento.tipo, arquivoId: documento.arquivoId },
      opcoes,
    );

    return gravou ? { resultado: 'pronto', trechos, tokens } : { resultado: 'obsoleto' };
  } catch (erro) {
    const definitiva = erro instanceof FalhaDefinitiva;

    if (!definitiva && !opcoes.tentativaFinal) {
      console.error(
        `[conhecimento] documento ${documentoId} (tenant ${tenantId}) vai tentar de novo: ${codigoDoErro(erro)}`,
      );

      throw erro;
    }

    const motivo = definitiva
      ? erro.motivo
      : transitorioDaIA(erro)
        ? MOTIVOS_DE_ERRO.FALHA_NA_IA
        : MOTIVOS_DE_ERRO.FALHA_INTERNA;

    console.error(
      `[conhecimento] documento ${documentoId} (tenant ${tenantId}) com erro: ${motivo} (${codigoDoErro(erro)})`,
    );

    await marcarErro(tenantId, documentoId, versao, motivo);

    return { resultado: 'erro', motivo };
  }
}
