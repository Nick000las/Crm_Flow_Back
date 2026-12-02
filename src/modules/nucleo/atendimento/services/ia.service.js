/**
 * @file Orquestração de chamadas de LLM com controle de orçamento e medição de uso.
 */
import { loadEnv } from '#core/config/env.js';
import { AppError, erroDeValidacao } from '#core/errors/app-error.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';
import { uuidSchema } from '#shared/validators/index.js';

import { chamarIA } from '../adapters/ia-openai-compat.provider.js';
import { USO_IA } from '../constants.js';
import { custoEmCentavos, precoDoModelo } from './uso-ia.calculo.js';
import { podeUsarIA, registrarUsoIA } from './uso-ia.service.js';

/**
 * SERVICE: o ponto único de chamada à IA (C6). Nenhum outro código chama o
 * provedor: aqui se confere se pode usar (`podeUsarIA`), se o modelo está na
 * tabela de preços, chama o adapter e registra o uso com o custo calculado.
 *
 * - Barrado (módulo ou flag desligados, sem teto, teto atingido): devolve
 *   `{ semIA: true, motivo }` sem chamar o provedor. O chamador cai para o
 *   transbordo ou a mensagem fixa.
 * - Modelo fora da tabela de preços: recusa, sem chamar nem registrar.
 * - Falha do provedor: lança o `ErroDaIA` (`transitorio` diz se vale tentar
 *   de novo) e **não registra uso** (C6-4).
 * - Prompt e resposta nunca são gravados nem logados: o log leva só ids,
 *   modelo, tokens e códigos. A resposta só volta a quem chamou.
 *
 * @typedef {import('../adapters/ia-openai-compat.provider.js').MensagemDaIA} MensagemDaIA
 * @typedef {Partial<ReturnType<typeof loadEnv>>} ConfigDaIA
 * @typedef {{ semIA: true, motivo: string }} SemIA
 * @typedef {{
 *   semIA: false, texto: string, modelo: string,
 *   tokens: { entrada: number, saida: number, cache: number }, custoCentavos: number,
 * }} RespostaGerada
 */

/** @param {string} mensagem */
const erroDeConfiguracao = (mensagem) =>
  new AppError({
    statusCode: HTTP_STATUS.SERVICE_UNAVAILABLE,
    code: ERROR_CODES.EXTERNAL_SERVICE_UNAVAILABLE,
    message: mensagem,
  });

/** @param {unknown} mensagens */
function validarMensagens(mensagens) {
  const valido =
    Array.isArray(mensagens) &&
    mensagens.length > 0 &&
    mensagens.every(
      (mensagem) => typeof mensagem?.role === 'string' && typeof mensagem?.content === 'string',
    );

  if (!valido) {
    throw erroDeValidacao('mensagens', 'Informe ao menos uma mensagem com `role` e `content`.');
  }
}

/**
 * Gera uma resposta da IA, medindo o uso.
 *
 * @param {{
 *   tenantId: string, conversaId?: string | null, mensagens: MensagemDaIA[], maxTokens?: number,
 *   modulo?: string,
 * }} pedido
 * @param {{ config?: ConfigDaIA }} [opcoes]  `config` injeta `IA_*` (testes); o padrão é o ambiente
 * @returns {Promise<SemIA | RespostaGerada>}
 */
export async function gerarRespostaIA(pedido, { config } = {}) {
  const {
    tenantId,
    conversaId = null,
    mensagens,
    maxTokens,
    modulo = USO_IA.MODULO_PADRAO,
  } = pedido ?? {};

  if (!uuidSchema.safeParse(tenantId).success) {
    throw erroDeValidacao('tenantId', 'Tenant inválido.');
  }

  validarMensagens(mensagens);

  const permissao = await podeUsarIA(tenantId);

  if (!permissao.permitido) {
    return { semIA: true, motivo: /** @type {string} */ (permissao.motivo) };
  }

  const { IA_BASE_URL: baseUrl, IA_API_KEY: apiKey, IA_MODELO: modelo } = config ?? loadEnv();

  if (!baseUrl || !apiKey || !modelo) {
    console.error(`[atendimento] IA sem configuração (IA_BASE_URL, IA_API_KEY, IA_MODELO)`);

    throw erroDeConfiguracao('A IA não está configurada.');
  }

  if (!precoDoModelo(modelo)) {
    console.error(`[atendimento] IA recusada: modelo ${modelo} fora da tabela de preços`);

    throw erroDeConfiguracao('O modelo de IA configurado não está na tabela de preços.');
  }

  /** @type {Awaited<ReturnType<typeof chamarIA>>} */
  let resposta;

  try {
    resposta = await chamarIA({ baseUrl, apiKey, modelo, mensagens, maxTokens });
  } catch (erro) {
    const { codigo } = /** @type {{ codigo?: string }} */ (erro ?? {});

    console.error(
      `[atendimento] chamada de IA falhou (tenant ${tenantId}, modelo ${modelo}): ${codigo ?? 'erro'}`,
    );

    throw erro;
  }

  const { texto, tokensEntrada, tokensSaida, tokensCache, usageAusente } = resposta;

  if (usageAusente) {
    console.warn(
      `[atendimento] resposta de IA sem usage (tenant ${tenantId}, modelo ${modelo}): usage_ausente; uso registrado com 0`,
    );
  }

  const custoCentavos = /** @type {number} */ (
    custoEmCentavos({ modelo, tokensEntrada, tokensSaida, tokensCache })
  );

  await registrarUsoIA({
    tenantId,
    modulo,
    conversaId,
    modelo,
    tokensEntrada,
    tokensSaida,
    tokensCache,
    custoEstimadoCentavos: custoCentavos,
    em: new Date(),
  });

  return {
    semIA: false,
    texto,
    modelo,
    tokens: { entrada: tokensEntrada, saida: tokensSaida, cache: tokensCache },
    custoCentavos,
  };
}
