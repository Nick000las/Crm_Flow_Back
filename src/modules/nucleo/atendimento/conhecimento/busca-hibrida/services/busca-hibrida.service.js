/**
 * @file SERVICE: `buscarConhecimento` (C11 v2, S2-C03), a busca HÍBRIDA nos trechos da base de
 * conhecimento: vetor (cosseno) + texto (tsvector português) fundidos por RRF, só do tenant e
 * de documento ativo, com cache curto, pulo da pergunta trivial e do tenant sem documento, e
 * degradação para só texto quando os embeddings faltam ou falham.
 */
import { createHash } from 'node:crypto';

import { cacheDel, cacheGet, cacheSet } from '#core/cache/cache.js';
import { AppError, erroDeValidacao } from '#core/errors/app-error.js';
import { gerarEmbeddingsIA } from '#modules/nucleo/atendimento/services/ia.service.js';
import { uuidSchema } from '#shared/validators/index.js';

import { buscarCandidatos, temTrechosAtivos } from '../adapters/busca-hibrida.repository.js';
import {
  BLOCO,
  CACHE_DA_BUSCA as CACHE,
  FUSAO,
  MODOS_DA_BUSCA,
  MOTIVOS_DA_BUSCA,
  PREFIXO_DO_LOG,
} from '../constants.js';
import { consultaTextual, normalizarPergunta, perguntaTrivial } from '../consulta.js';
import { cortarParaOPrompt, fundirRankings } from '../fusao.js';
import { ordenarPorPrecedencia } from '../precedencia.js';

/**
 * @typedef {{
 *   fonteId: string, documentoId: string, trechoId: string, titulo: string,
 *   categoria: string | null, pagina: number | null, texto: string, pontuacao: number,
 *   similaridade: number | null, posicaoNoVetor: number | null, posicaoNoTexto: number | null,
 *   pareceTabelaDePreco: boolean, tokens: number,
 * }} TrechoDoConhecimento
 *   `fonteId` = id do documento (contrato C11 v2); `pontuacao` = RRF ajustado (maior = melhor);
 *   `similaridade` = cosseno (só na híbrida). `texto` é DADO do dono, já cortado para o prompt.
 * @typedef {{ consultasAoBanco: number, chamadasAoProvedor: number, vetorDoCache: boolean }} Medicao
 * @typedef {{
 *   modo: 'hibrida' | 'texto' | 'pulada', motivo: string | null,
 *   trechos: TrechoDoConhecimento[], tokens: number, medicao: Medicao,
 * }} ResultadoDaBusca
 * @typedef {{ limite?: number, agora?: Date, config?: object,
 *   provedor?: import('#modules/nucleo/atendimento/services/ia.service.js').ProvedorDeEmbeddings,
 * }} OpcoesDaBusca
 */

const chaveDosAtivos = (tenantId) => `${CACHE.PREFIXO}:ativos:${tenantId}`;
const chaveSemVetor = (tenantId) => `${CACHE.PREFIXO}:sem-vetor:${tenantId}`;
const chaveDoVetor = (tenantId, normalizada) =>
  `${CACHE.PREFIXO}:vetor:${tenantId}:${createHash('sha256').update(normalizada).digest('hex')}`;

/** @param {unknown} erro */
function codigoDoErro(erro) {
  const { name, codigo } = /** @type {{ name?: string, codigo?: string }} */ (erro ?? {});

  return [name, codigo].filter(Boolean).join('/') || 'erro';
}

/** @param {number[]} vetor */
function vetorCompacto(vetor) {
  const fator = FUSAO.BASE_DECIMAL ** CACHE.CASAS_DO_VETOR;

  return vetor.map((valor) => Math.round(valor * fator) / fator);
}

/**
 * Apaga o "tem documento ativo?" do tenant: chamado depois que um documento fica pronto, é
 * excluído ou muda de validade/arquivamento. Nunca lança (o TTL curto cobre uma perda).
 *
 * @param {string} tenantId
 */
export async function invalidarConhecimentoDoTenant(tenantId) {
  try {
    await cacheDel(chaveDosAtivos(tenantId));
  } catch {
    // o TTL de ATIVOS_TTL_S limita o atraso
  }
}

/**
 * @param {string} tenantId
 * @param {Date} agora
 * @param {Medicao} medicao
 */
async function tenantTemDocumentos(tenantId, agora, medicao) {
  const emCache = await cacheGet(chaveDosAtivos(tenantId));

  if (typeof emCache === 'boolean') {
    return emCache;
  }

  medicao.consultasAoBanco += 1;

  const tem = await temTrechosAtivos(tenantId, agora);

  await cacheSet(chaveDosAtivos(tenantId), tem, CACHE.ATIVOS_TTL_S);

  return tem;
}

/**
 * O vetor da pergunta, do cache ou do provedor (custo no C6 pelo ponto único). Indisponível:
 * `{ vetor: null, motivo }`, guardado por `SEM_VETOR_TTL_S` (nem nova tentativa nem novo aviso
 * a cada rodada). Nunca lança.
 *
 * @param {string} tenantId
 * @param {string} normalizada
 * @param {OpcoesDaBusca} opcoes
 * @param {Medicao} medicao
 * @returns {Promise<{ vetor: number[] | null, motivo: string | null }>}
 */
async function vetorDaPergunta(tenantId, normalizada, opcoes, medicao) {
  const semVetor = await cacheGet(chaveSemVetor(tenantId));

  if (typeof semVetor === 'string') {
    return { vetor: null, motivo: semVetor };
  }

  const chave = chaveDoVetor(tenantId, normalizada);
  const emCache = await cacheGet(chave);

  if (Array.isArray(emCache)) {
    medicao.vetorDoCache = true;

    return { vetor: /** @type {number[]} */ (emCache), motivo: null };
  }

  /** @type {string} */
  let motivo;

  try {
    medicao.chamadasAoProvedor += 1;

    const resposta = await gerarEmbeddingsIA(
      { tenantId, textos: [normalizada] },
      /** @type {any} */ ({ config: opcoes.config, provedor: opcoes.provedor }),
    );

    if (!resposta.semIA) {
      const vetor = resposta.vetores[0];

      await cacheSet(chave, vetorCompacto(vetor), CACHE.VETOR_TTL_S);

      return { vetor, motivo: null };
    }

    motivo = MOTIVOS_DA_BUSCA.IA_BLOQUEADA;
  } catch (erro) {
    motivo =
      erro instanceof AppError
        ? MOTIVOS_DA_BUSCA.EMBEDDINGS_NAO_CONFIGURADOS
        : MOTIVOS_DA_BUSCA.FALHA_NOS_EMBEDDINGS;

    console.warn(
      `${PREFIXO_DO_LOG} embeddings indisponíveis (tenant ${tenantId}): ${codigoDoErro(erro)}`,
    );
  }

  console.warn(`${PREFIXO_DO_LOG} busca só por texto (tenant ${tenantId}): ${motivo}`);
  await cacheSet(chaveSemVetor(tenantId), motivo, CACHE.SEM_VETOR_TTL_S);

  return { vetor: null, motivo };
}

/**
 * C11 v2: os trechos da base de conhecimento do tenant que respondem à pergunta, no máximo
 * `limite` (padrão `BLOCO.TRECHOS`), já cortados para o prompt (caracteres por trecho e tokens
 * totais). Só do tenant (RLS + filtro), só de documento ativo e dentro da validade.
 *
 * - Pergunta vazia ou trivial, ou tenant sem documento ativo: `modo: 'pulada'`, sem provedor
 *   (e, com o "tem documento?" em cache, sem banco).
 * - Embeddings sem chave, barrados ou fora: `modo: 'texto'` (só a busca textual), com aviso.
 * - O RAG NÃO é fonte de preço nem de composição (decisão 1): FAQ e política sobem, trecho com
 *   cara de tabela de preço desce, e o bloco do prompt diz isso ao modelo.
 *
 * Lança só com tenant inválido ou banco fora (quem chama na rodada trata: `conhecimentoDaRodada`).
 *
 * @param {string} tenantId
 * @param {unknown} pergunta  o texto do cliente (bruto)
 * @param {OpcoesDaBusca} [opcoes]
 * @returns {Promise<ResultadoDaBusca>}
 */
export async function buscarConhecimento(tenantId, pergunta, opcoes = {}) {
  if (!uuidSchema.safeParse(tenantId).success) {
    throw erroDeValidacao('tenantId', 'Tenant inválido.');
  }

  const { limite = BLOCO.TRECHOS, agora = new Date() } = opcoes;
  /** @type {Medicao} */
  const medicao = { consultasAoBanco: 0, chamadasAoProvedor: 0, vetorDoCache: false };
  const pulada = (motivo) => ({
    modo: MODOS_DA_BUSCA.PULADA,
    motivo,
    trechos: [],
    tokens: 0,
    medicao,
  });
  const normalizada = normalizarPergunta(pergunta);

  if (!normalizada) {
    return pulada(MOTIVOS_DA_BUSCA.SEM_PERGUNTA);
  }

  if (perguntaTrivial(normalizada)) {
    return pulada(MOTIVOS_DA_BUSCA.PERGUNTA_TRIVIAL);
  }

  if (!(await tenantTemDocumentos(tenantId, agora, medicao))) {
    return pulada(MOTIVOS_DA_BUSCA.SEM_DOCUMENTOS);
  }

  const { vetor, motivo } = await vetorDaPergunta(tenantId, normalizada, opcoes, medicao);

  medicao.consultasAoBanco += 1;

  const listas = await buscarCandidatos(tenantId, {
    vetor,
    consulta: consultaTextual(normalizada),
    limite: FUSAO.CANDIDATOS_POR_RANKING,
    efSearch: FUSAO.EF_SEARCH,
    agora,
  });
  const escolhidos = cortarParaOPrompt(ordenarPorPrecedencia(fundirRankings(listas)), { limite });

  return {
    modo: vetor ? MODOS_DA_BUSCA.HIBRIDA : MODOS_DA_BUSCA.TEXTO,
    motivo,
    trechos: escolhidos.map((trecho) => ({
      fonteId: trecho.documentoId,
      documentoId: trecho.documentoId,
      trechoId: trecho.trechoId,
      titulo: trecho.titulo,
      categoria: trecho.categoria ?? null,
      pagina: trecho.pagina ?? null,
      texto: trecho.texto,
      pontuacao: trecho.pontuacao,
      similaridade: trecho.similaridade,
      posicaoNoVetor: trecho.posicaoNoVetor,
      posicaoNoTexto: trecho.posicaoNoTexto,
      pareceTabelaDePreco: trecho.pareceTabelaDePreco,
      tokens: trecho.tokens,
    })),
    tokens: escolhidos.reduce((total, trecho) => total + trecho.tokens, 0),
    medicao,
  };
}
