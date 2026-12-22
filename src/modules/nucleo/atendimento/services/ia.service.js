/**
 * @file Orquestração de chamadas de LLM com controle de orçamento e medição de uso.
 */
import { Buffer } from 'node:buffer';

import { loadEnv } from '#core/config/env.js';
import { AppError, erroDeValidacao } from '#core/errors/app-error.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';
import { uuidSchema } from '#shared/validators/index.js';

import {
  chamarIA,
  ErroDaIA,
  gerarEmbeddings,
  transcreverAudio,
} from '../adapters/ia-openai-compat.provider.js';
import { USO_IA } from '../constants.js';
import { custoEmCentavos, precoDoModelo, segundosEmMinutos } from './uso-ia.calculo.js';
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
 * @typedef {{
 *   semIA: false, texto: string, modelo: string, minutos: number, custoCentavos: number,
 * }} AudioTranscrito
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
 *   modulo?: string, timeoutMs?: number,
 * }} pedido  `timeoutMs` só para resposta longa (S3-E02); sem ele, `IA_PROVEDOR.TIMEOUT_MS`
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
    timeoutMs,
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
    resposta = await chamarIA({ baseUrl, apiKey, modelo, mensagens, maxTokens, timeoutMs });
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
    unidade: USO_IA.UNIDADES.TOKENS,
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

/**
 * Transcreve um áudio (C6 v2), medindo o uso em minutos. Mesmas regras de
 * `gerarRespostaIA`: confere `podeUsarIA` **antes** de tocar o provedor
 * (barrado: `{ semIA: true, motivo }`, sem chamar nem gravar), recusa modelo
 * ausente ou fora da tabela (503) e não registra uso se o provedor falhar. Os
 * minutos vêm da duração da resposta (sem ela, no mínimo 1 segundo, com o log
 * `duracao_ausente`). Áudio e texto transcrito nunca vão para log nem para
 * `uso_ia`; gravar `mensagens.transcricao` é de quem chama (S1-C05).
 *
 * @param {{
 *   tenantId: string, conversaId?: string | null, mensagemId: string,
 *   audio: { buffer: Uint8Array, mime: string, nome: string }, idioma?: string,
 * }} pedido
 * @param {{ config?: ConfigDaIA }} [opcoes]
 * @returns {Promise<SemIA | AudioTranscrito>}
 */
export async function transcreverAudioIA(pedido, { config } = {}) {
  const { tenantId, conversaId = null, mensagemId, audio, idioma = 'pt' } = pedido ?? {};

  if (!uuidSchema.safeParse(tenantId).success) {
    throw erroDeValidacao('tenantId', 'Tenant inválido.');
  }

  if (!uuidSchema.safeParse(mensagemId).success) {
    throw erroDeValidacao('mensagemId', 'Mensagem inválida.');
  }

  if (!(audio?.buffer instanceof Uint8Array) || audio.buffer.length === 0) {
    throw erroDeValidacao('audio', 'Informe o áudio a transcrever.');
  }

  const permissao = await podeUsarIA(tenantId);

  if (!permissao.permitido) {
    return { semIA: true, motivo: /** @type {string} */ (permissao.motivo) };
  }

  const {
    IA_BASE_URL: baseUrl,
    IA_API_KEY: apiKey,
    IA_MODELO_TRANSCRICAO: modelo,
  } = config ?? loadEnv();

  if (!baseUrl || !apiKey || !modelo) {
    console.error(
      `[atendimento] transcrição sem configuração (IA_BASE_URL, IA_API_KEY, IA_MODELO_TRANSCRICAO)`,
    );

    throw erroDeConfiguracao('A transcrição de áudio não está configurada.');
  }

  if (precoDoModelo(modelo)?.unidade !== USO_IA.UNIDADES.MINUTOS) {
    console.error(
      `[atendimento] transcrição recusada: modelo ${modelo} fora da tabela de preços por minuto`,
    );

    throw erroDeConfiguracao('O modelo de transcrição não está na tabela de preços por minuto.');
  }

  /** @type {Awaited<ReturnType<typeof transcreverAudio>>} */
  let resposta;

  try {
    resposta = await transcreverAudio({ baseUrl, apiKey, modelo, audio, idioma });
  } catch (erro) {
    const { codigo } = /** @type {{ codigo?: string }} */ (erro ?? {});

    console.error(
      `[atendimento] transcrição falhou (tenant ${tenantId}, mensagem ${mensagemId}, modelo ${modelo}): ${codigo ?? 'erro'}`,
    );

    throw erro;
  }

  const { minutos, duracaoAusente } = segundosEmMinutos(resposta.duracaoSegundos);

  if (duracaoAusente) {
    console.warn(
      `[atendimento] transcrição sem duração (tenant ${tenantId}, modelo ${modelo}): duracao_ausente; uso registrado com 1 segundo`,
    );
  }

  const custoCentavos = /** @type {number} */ (
    custoEmCentavos({ modelo, unidade: USO_IA.UNIDADES.MINUTOS, quantidade: minutos })
  );

  await registrarUsoIA({
    tenantId,
    modulo: USO_IA.MODULO_PADRAO,
    conversaId,
    modelo,
    unidade: USO_IA.UNIDADES.MINUTOS,
    quantidade: minutos,
    custoEstimadoCentavos: custoCentavos,
    em: new Date(),
  });

  return { semIA: false, texto: resposta.texto, modelo, minutos, custoCentavos };
}

/** Dimensões do vetor guardado (`vector(1536)`, migration 0121; D-S2-5). */
const DIMENSOES_DO_EMBEDDING = 1_536;

/**
 * @typedef {{
 *   gerarEmbeddings: (pedido: { baseUrl: string, apiKey: string, modelo: string, textos: string[] })
 *     => Promise<{ vetores: number[][], tokens: number, usageAusente: boolean }>,
 * }} ProvedorDeEmbeddings
 * @typedef {{
 *   semIA: false, vetores: number[][], modelo: string, tokens: number, custoCentavos: number,
 * }} EmbeddingsGerados
 */

/** @param {unknown} vetores @param {number} quantidade */
function vetoresValidos(vetores, quantidade) {
  return (
    Array.isArray(vetores) &&
    vetores.length === quantidade &&
    vetores.every(
      (vetor) =>
        Array.isArray(vetor) &&
        vetor.length === DIMENSOES_DO_EMBEDDING &&
        vetor.every((valor) => typeof valor === 'number' && Number.isFinite(valor)),
    )
  );
}

/**
 * Embeddings de uma lista de textos (S2-C01, base de conhecimento), medindo o uso no C6 em
 * tokens. Mesmas regras de `gerarRespostaIA`: `podeUsarIA` antes do provedor (barrado:
 * `{ semIA: true, motivo }`, sem chamar nem gravar), modelo ausente ou fora da tabela é 503,
 * falha do provedor não registra uso. O vetor precisa ter 1.536 dimensões (senão `ErroDaIA`
 * definitivo, sem registrar). Os textos nunca vão para log nem para `uso_ia`.
 *
 * Configuração: `IA_MODELO_EMBEDDINGS` (D-S2-5: `text-embedding-3-small`), com
 * `IA_EMBEDDINGS_BASE_URL`/`IA_EMBEDDINGS_API_KEY` opcionais (o padrão são `IA_BASE_URL` e
 * `IA_API_KEY`), para usar a OpenAI nos embeddings mesmo com outro provedor na conversa.
 *
 * @param {{ tenantId: string, textos: string[], modulo?: string }} pedido
 * @param {{ config?: ConfigDaIA, provedor?: ProvedorDeEmbeddings }} [opcoes]
 *   `provedor` injeta um falso nos testes (nenhuma chamada de rede); o padrão é o adapter HTTP
 * @returns {Promise<SemIA | EmbeddingsGerados>}
 */
export async function gerarEmbeddingsIA(pedido, { config, provedor = { gerarEmbeddings } } = {}) {
  const { tenantId, textos, modulo = USO_IA.MODULO_PADRAO } = pedido ?? {};

  if (!uuidSchema.safeParse(tenantId).success) {
    throw erroDeValidacao('tenantId', 'Tenant inválido.');
  }

  const textosValidos =
    Array.isArray(textos) &&
    textos.length > 0 &&
    textos.every((texto) => typeof texto === 'string' && texto.trim().length > 0);

  if (!textosValidos) {
    throw erroDeValidacao('textos', 'Informe ao menos um texto não vazio.');
  }

  const permissao = await podeUsarIA(tenantId);

  if (!permissao.permitido) {
    return { semIA: true, motivo: /** @type {string} */ (permissao.motivo) };
  }

  const ambiente = config ?? loadEnv();
  const baseUrl = ambiente.IA_EMBEDDINGS_BASE_URL ?? ambiente.IA_BASE_URL;
  const apiKey = ambiente.IA_EMBEDDINGS_API_KEY ?? ambiente.IA_API_KEY;
  const modelo = ambiente.IA_MODELO_EMBEDDINGS;

  if (!baseUrl || !apiKey || !modelo) {
    console.error(
      `[atendimento] embeddings sem configuração (IA_MODELO_EMBEDDINGS e a URL e a chave da IA)`,
    );

    throw erroDeConfiguracao('Os embeddings da base de conhecimento não estão configurados.');
  }

  if (precoDoModelo(modelo)?.unidade !== USO_IA.UNIDADES.TOKENS) {
    console.error(`[atendimento] embeddings recusados: modelo ${modelo} fora da tabela de preços`);

    throw erroDeConfiguracao('O modelo de embeddings não está na tabela de preços.');
  }

  /** @type {Awaited<ReturnType<ProvedorDeEmbeddings['gerarEmbeddings']>>} */
  let resposta;

  try {
    resposta = await provedor.gerarEmbeddings({ baseUrl, apiKey, modelo, textos });
  } catch (erro) {
    const { codigo } = /** @type {{ codigo?: string }} */ (erro ?? {});

    console.error(
      `[atendimento] embeddings falharam (tenant ${tenantId}, modelo ${modelo}): ${codigo ?? 'erro'}`,
    );

    throw erro;
  }

  if (!vetoresValidos(resposta?.vetores, textos.length)) {
    console.error(
      `[atendimento] embeddings inválidos (tenant ${tenantId}, modelo ${modelo}): dimensao_invalida`,
    );

    throw new ErroDaIA('dimensao_invalida', false);
  }

  if (resposta.usageAusente) {
    console.warn(
      `[atendimento] embeddings sem usage (tenant ${tenantId}, modelo ${modelo}): usage_ausente; uso registrado com 0`,
    );
  }

  const tokens = resposta.tokens;
  const custoCentavos = /** @type {number} */ (
    custoEmCentavos({ modelo, tokensEntrada: tokens, tokensSaida: 0 })
  );

  await registrarUsoIA({
    tenantId,
    modulo,
    conversaId: null,
    modelo,
    unidade: USO_IA.UNIDADES.TOKENS,
    tokensEntrada: tokens,
    tokensSaida: 0,
    tokensCache: 0,
    custoEstimadoCentavos: custoCentavos,
    em: new Date(),
  });

  return { semIA: false, vetores: resposta.vetores, modelo, tokens, custoCentavos };
}

/**
 * @typedef {{
 *   descrever: (pedido: { baseUrl: string, apiKey: string, modelo: string, instrucao: string,
 *     imagem: { buffer: Uint8Array, mime: string }, maxTokens?: number })
 *     => Promise<{ texto: string, tokensEntrada: number, tokensSaida: number,
 *       tokensCache: number, usageAusente: boolean }>,
 * }} ProvedorDeVisao
 * @typedef {{
 *   semIA: false, texto: string, modelo: string,
 *   tokens: { entrada: number, saida: number, cache: number }, custoCentavos: number,
 * }} ImagemDescrita
 */

/** O provedor de visão real: o mesmo `/chat/completions`, com a imagem em `image_url` (data URL). */
/** @type {ProvedorDeVisao} */
const PROVEDOR_DE_VISAO_REAL = Object.freeze({
  descrever: ({ baseUrl, apiKey, modelo, instrucao, imagem, maxTokens }) =>
    chamarIA({
      baseUrl,
      apiKey,
      modelo,
      maxTokens,
      mensagens: [
        { role: 'system', content: instrucao },
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Descreva esta imagem no JSON pedido.' },
            {
              type: 'image_url',
              // `low`: custo fixo e baixo por imagem (a leitura de comprovante e print basta).
              image_url: {
                url: `data:${imagem.mime};base64,${Buffer.from(imagem.buffer).toString('base64')}`,
                detail: 'low',
              },
            },
          ],
        },
      ],
    }),
});

/**
 * Entende uma imagem (S2-D05, ENT-04), medindo o uso no C6 em tokens (os de imagem entram em
 * `prompt_tokens`). Mesmas regras de `gerarRespostaIA`: `podeUsarIA` antes de tocar o provedor
 * (barrado: `{ semIA: true, motivo }`), falha do provedor não registra uso. DIFERENÇA: sem
 * `IA_MODELO_VISAO` (ou sem URL e chave) o recurso fica desligado, sem erro: devolve
 * `{ semIA: true, motivo: 'visao_nao_configurada' }` e o bot segue como antes.
 *
 * A imagem e a descrição nunca vão para log nem para `uso_ia`; gravar a leitura é de quem chama.
 * O provedor é injetável (`opcoes.provedor`): os testes usam um falso, sem rede.
 *
 * @param {{
 *   tenantId: string, conversaId?: string | null, instrucao: string,
 *   imagem: { buffer: Uint8Array, mime: string }, maxTokens?: number,
 * }} pedido
 * @param {{ config?: ConfigDaIA, provedor?: ProvedorDeVisao }} [opcoes]
 * @returns {Promise<SemIA | ImagemDescrita>}
 */
export async function descreverImagemIA(
  pedido,
  { config, provedor = PROVEDOR_DE_VISAO_REAL } = {},
) {
  const { tenantId, conversaId = null, instrucao, imagem, maxTokens } = pedido ?? {};

  if (!uuidSchema.safeParse(tenantId).success) {
    throw erroDeValidacao('tenantId', 'Tenant inválido.');
  }

  if (!(imagem?.buffer instanceof Uint8Array) || imagem.buffer.length === 0) {
    throw erroDeValidacao('imagem', 'Informe a imagem a descrever.');
  }

  const { IA_BASE_URL: baseUrl, IA_API_KEY: apiKey, IA_MODELO_VISAO: modelo } = config ?? loadEnv();

  // Antes do teto: sem visão configurada, nada a medir nem a barrar.
  if (!baseUrl || !apiKey || !modelo || !precoDoModelo(modelo)) {
    return { semIA: true, motivo: 'visao_nao_configurada' };
  }

  const permissao = await podeUsarIA(tenantId);

  if (!permissao.permitido) {
    return { semIA: true, motivo: /** @type {string} */ (permissao.motivo) };
  }

  /** @type {Awaited<ReturnType<ProvedorDeVisao['descrever']>>} */
  let resposta;

  try {
    resposta = await provedor.descrever({ baseUrl, apiKey, modelo, instrucao, imagem, maxTokens });
  } catch (erro) {
    const { codigo } = /** @type {{ codigo?: string }} */ (erro ?? {});

    console.error(
      `[atendimento] leitura de imagem falhou (tenant ${tenantId}, modelo ${modelo}): ${codigo ?? 'erro'}`,
    );

    throw erro;
  }

  const { texto, tokensEntrada, tokensSaida, tokensCache, usageAusente } = resposta;

  if (usageAusente) {
    console.warn(
      `[atendimento] leitura de imagem sem usage (tenant ${tenantId}, modelo ${modelo}): usage_ausente; uso registrado com 0`,
    );
  }

  const custoCentavos = /** @type {number} */ (
    custoEmCentavos({ modelo, tokensEntrada, tokensSaida, tokensCache })
  );

  await registrarUsoIA({
    tenantId,
    modulo: USO_IA.MODULO_PADRAO,
    conversaId,
    modelo,
    unidade: USO_IA.UNIDADES.TOKENS,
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
