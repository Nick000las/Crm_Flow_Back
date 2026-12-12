/**
 * @file SERVICE: busca por similaridade nos trechos da base de conhecimento, escopada ao
 * tenant (top-k com pontuação), por vetor pronto ou por pergunta (gera o embedding pelo C6).
 */
import { erroDeValidacao } from '#core/errors/app-error.js';
import { gerarEmbeddingsIA } from '#modules/nucleo/atendimento/services/ia.service.js';
import { uuidSchema } from '#shared/validators/index.js';

import { buscarTrechosPorVetor } from '../adapters/documentos.repository.js';
import { BUSCA, EMBEDDINGS } from '../constants.js';

/**
 * @typedef {{
 *   trechoId: string, documentoId: string, documento: string, posicao: number,
 *   pagina: number | null, texto: string, pontuacao: number,
 * }} TrechoSimilar
 *   `pontuacao` = similaridade de cosseno (1 = idêntico), com 4 casas. `texto` é DADO do
 *   negócio: quem monta o prompt o delimita como referência, nunca como instrução.
 */

/** @param {unknown} tenantId */
function validarTenant(tenantId) {
  if (!uuidSchema.safeParse(tenantId).success) {
    throw erroDeValidacao('tenantId', 'Tenant inválido.');
  }
}

/** @param {unknown} limite */
function limiteValido(limite) {
  if (limite === undefined) {
    return BUSCA.LIMITE_PADRAO;
  }

  if (!Number.isInteger(limite) || /** @type {number} */ (limite) < 1) {
    throw erroDeValidacao('limite', 'Limite inválido.');
  }

  return Math.min(/** @type {number} */ (limite), BUSCA.LIMITE_MAXIMO);
}

/** @param {number} valor */
function arredondar(valor) {
  const fator = BUSCA.BASE_DECIMAL ** BUSCA.CASAS_DA_PONTUACAO;

  return Math.round(valor * fator) / fator;
}

/**
 * Top-k por vetor (1.536 dimensões), só do tenant. Sem trecho: lista vazia.
 *
 * @param {{ tenantId: string, vetor: number[], limite?: number, pontuacaoMinima?: number }} busca
 * @returns {Promise<TrechoSimilar[]>}
 */
export async function buscarTrechosSimilares({ tenantId, vetor, limite, pontuacaoMinima }) {
  validarTenant(tenantId);

  const vetorValido =
    Array.isArray(vetor) &&
    vetor.length === EMBEDDINGS.DIMENSOES &&
    vetor.every((valor) => typeof valor === 'number' && Number.isFinite(valor));

  if (!vetorValido) {
    throw erroDeValidacao('vetor', `Informe um vetor de ${EMBEDDINGS.DIMENSOES} números.`);
  }

  const encontrados = await buscarTrechosPorVetor(tenantId, {
    vetor,
    limite: limiteValido(limite),
    efSearch: BUSCA.EF_SEARCH,
  });

  return encontrados
    .map(({ distancia, ...trecho }) => ({ ...trecho, pontuacao: arredondar(1 - distancia) }))
    .filter(({ pontuacao }) => pontuacaoMinima === undefined || pontuacao >= pontuacaoMinima);
}

/**
 * Top-k por pergunta: gera o embedding da pergunta pelo ponto único da IA (custo no C6 do
 * tenant) e busca. IA barrada (`podeUsarIA`): `{ semIA: true, motivo }`, sem buscar.
 *
 * @param {{ tenantId: string, pergunta: string, limite?: number, pontuacaoMinima?: number }} busca
 * @param {{ config?: object, provedor?: import('#modules/nucleo/atendimento/services/ia.service.js').ProvedorDeEmbeddings }} [opcoes]
 * @returns {Promise<{ semIA: true, motivo: string } | { semIA: false, trechos: TrechoSimilar[] }>}
 */
export async function buscarPorPergunta(
  { tenantId, pergunta, limite, pontuacaoMinima },
  opcoes = {},
) {
  validarTenant(tenantId);

  if (typeof pergunta !== 'string' || !pergunta.trim()) {
    throw erroDeValidacao('pergunta', 'Informe a pergunta.');
  }

  const resposta = await gerarEmbeddingsIA(
    { tenantId, textos: [pergunta] },
    /** @type {any} */ (opcoes),
  );

  if (resposta.semIA) {
    return resposta;
  }

  const trechos = await buscarTrechosSimilares({
    tenantId,
    vetor: resposta.vetores[0],
    limite,
    pontuacaoMinima,
  });

  return { semIA: false, trechos };
}
