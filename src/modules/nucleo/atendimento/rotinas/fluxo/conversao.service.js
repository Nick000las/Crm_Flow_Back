/**
 * @file Conversão da rotina em texto para fluxo (S3-E02, CFG-08): simples (sem IA) ou com IA, uma
 * chamada só e sem retentativa. Sem IA, com falha dela ou resposta inválida, devolve a conversão
 * simples e diz o motivo. Não grava nada: o dono revisa e salva. Custo e teto do mês pelo C6
 * (`uso_ia`), mais um limite próprio de pedidos. Log só com ids e códigos.
 * @layer service
 */
import { incrementarContador } from '#core/cache/contador-janela.js';
import { AppError } from '#core/errors/app-error.js';
import { gerarRespostaIA } from '#modules/nucleo/atendimento/services/ia.service.js';
import { HTTP_STATUS, TIME_UNITS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { obterCatalogoDoFluxo } from './catalogo-do-fluxo.service.js';
import {
  AVISOS_DA_CONVERSAO,
  CONVERSAO_COM_IA,
  MODOS_DA_CONVERSAO,
  MOTIVOS_DO_SIMPLES as MOTIVOS,
  ORIGENS_DO_GRAFO,
  PREFIXO_DO_LOG,
  TAXAS_DA_CONVERSAO,
  TIPOS_DE_NO,
} from './constants.js';
import { posicionarEmCamadas } from './posicoes.js';
import { lerFluxoDaIA, mensagensDaConversao } from './prompt-da-conversao.js';
import { avisoDaNaoCitada, perguntaDaInterativa, textoEmGrafo } from './texto-em-grafo.js';
import { itemDoFluxo, validarGrafo } from './validador.js';

/**
 * @typedef {import('./catalogo-do-fluxo.service.js').CatalogoDoFluxo} CatalogoDoFluxo
 * @typedef {import('./texto-em-grafo.js').RotinaEmTexto} RotinaEmTexto
 * @typedef {import('./grafo-em-texto.js').ItemDoFluxo} ItemDoFluxo
 * @typedef {{ rotina: RotinaEmTexto, catalogo: CatalogoDoFluxo }} PedidoDeConversao
 * @typedef {{
 *   grafo: import('./grafo.schema.js').Grafo, origem: 'ia' | 'simples', motivo: string | null,
 *   avisos: ItemDoFluxo[], custoCentavos: number | null,
 * }} FluxoConvertido
 */

/**
 * Conta o pedido nas janelas do usuário e da empresa; estourou, 429 com `Retry-After`.
 *
 * @param {{ tenantId: string, usuarioId: string }} autor
 */
async function exigirTaxaLivre({ tenantId, usuarioId }) {
  for (const { nome, porUsuario, maximo, janelaMs } of TAXAS_DA_CONVERSAO) {
    const chave = `${CONVERSAO_COM_IA.PREFIXO_DA_TAXA}${nome}:${tenantId}${porUsuario ? `:${usuarioId}` : ''}`;
    const { total, restanteMs } = await incrementarContador(chave, janelaMs);

    if (total > maximo) {
      const segundos = Math.max(1, Math.ceil(restanteMs / TIME_UNITS.MILLISECONDS_PER_SECOND));

      throw new AppError({
        statusCode: HTTP_STATUS.TOO_MANY_REQUESTS,
        code: ERROR_CODES.RATE_LIMITED,
        message:
          'Muitas conversões com IA. Aguarde um pouco ou use a conversão simples, que não tem limite.',
        headers: { 'Retry-After': String(segundos) },
      });
    }
  }
}

/**
 * Tira da rotina a ferramenta que o tenant não tem mais (módulo não contratado): o fluxo
 * convertido precisa abrir sem erro.
 *
 * @param {RotinaEmTexto} rotina
 * @param {CatalogoDoFluxo} catalogo
 */
function semFerramentasIndisponiveis(rotina, catalogo) {
  const nomes = new Set(catalogo.ferramentas.map((item) => item.nome));
  const ferramentas = rotina.ferramentas ?? [];

  return {
    rotina: { ...rotina, ferramentas: ferramentas.filter((item) => nomes.has(item.nome)) },
    avisos: ferramentas
      .filter((item) => !nomes.has(item.nome))
      .map((item) =>
        itemDoFluxo(
          AVISOS_DA_CONVERSAO.FERRAMENTA_RETIRADA,
          `A ferramenta "${item.nome}" não está disponível nesta conta e ficou fora do fluxo`,
        ),
      ),
  };
}

/**
 * Põe no fluxo da IA, soltas, as mensagens com opções que ela não usou: o dono liga ou apaga.
 *
 * @param {import('./grafo.schema.js').Grafo} grafo
 * @param {import('../interativas.js').Interativa[]} interativas
 */
function comInterativasSoltas(grafo, interativas) {
  const ids = new Set(grafo.nos.map((no) => no.id));
  const soltas = interativas.map((interativa) => {
    let id = `solta-${interativa.id.toLowerCase()}`;

    while (ids.has(id)) {
      id = `${id}-x`;
    }

    return { id, tipo: TIPOS_DE_NO.PERGUNTA, dados: perguntaDaInterativa(interativa) };
  });

  return {
    grafo: { ...grafo, nos: posicionarEmCamadas([...grafo.nos, ...soltas], grafo.arestas) },
    avisos: soltas.map((no, indice) => avisoDaNaoCitada(no.id, interativas[indice])),
  };
}

/**
 * O fluxo da resposta da IA, ou `null` se não serve: só passa o que o validador publicaria.
 *
 * @param {string} texto
 * @param {PedidoDeConversao} pedido
 */
function fluxoDaResposta(texto, { rotina, catalogo }) {
  const lido = lerFluxoDaIA(texto, { rotina, catalogo });
  const validado = lido && validarGrafo(lido.grafo, catalogo);

  if (!lido || !validado?.publicavel || !validado.grafo) {
    return null;
  }

  const completo = comInterativasSoltas(validado.grafo, lido.interativasSemUso);

  return validarGrafo(completo.grafo, catalogo).valido
    ? { grafo: completo.grafo, avisos: [...lido.avisos, ...completo.avisos] }
    : null;
}

/**
 * Uma chamada à IA. Nunca lança: devolve o fluxo ou o motivo de não haver.
 *
 * @param {string} tenantId
 * @param {PedidoDeConversao} pedido
 * @returns {Promise<{ fluxo: ReturnType<typeof fluxoDaResposta>, motivo: string | null,
 *   custoCentavos: number | null }>}
 */
async function converterComIA(tenantId, pedido) {
  let resposta;

  try {
    resposta = await gerarRespostaIA({
      tenantId,
      mensagens: mensagensDaConversao(pedido.rotina, pedido.catalogo),
      maxTokens: CONVERSAO_COM_IA.MAX_TOKENS,
      timeoutMs: CONVERSAO_COM_IA.TIMEOUT_MS,
      modulo: CONVERSAO_COM_IA.MODULO_DO_USO,
    });
  } catch (erro) {
    const { codigo, code, name } = /** @type {Record<string, string>} */ (erro ?? {});

    console.warn(
      `${PREFIXO_DO_LOG} conversão com IA falhou (tenant ${tenantId}): ${codigo ?? code ?? name ?? 'erro'}`,
    );

    return { fluxo: null, motivo: MOTIVOS.FALHA_DA_IA, custoCentavos: null };
  }

  if (resposta.semIA) {
    return { fluxo: null, motivo: MOTIVOS.SEM_IA, custoCentavos: null };
  }

  const fluxo = fluxoDaResposta(resposta.texto, pedido);
  const custoCentavos = resposta.custoCentavos ?? null;

  if (!fluxo) {
    console.warn(`${PREFIXO_DO_LOG} resposta da IA não é um fluxo válido (tenant ${tenantId})`);
  }

  return { fluxo, motivo: fluxo ? null : MOTIVOS.RESPOSTA_INVALIDA, custoCentavos };
}

/**
 * Converte a rotina em fluxo, sem gravar. No modo `ia` conta na taxa (429 ao estourar).
 * `custoCentavos` é o que a chamada custou, mesmo quando a resposta não serviu.
 *
 * @param {{ tenantId: string, usuarioId: string }} autor  do token, nunca do corpo
 * @param {{ rotina: RotinaEmTexto, modo: 'simples' | 'ia', catalogo?: CatalogoDoFluxo }} pedido
 *   `catalogo` quando quem chama já o leu
 * @returns {Promise<FluxoConvertido>}
 */
export async function converterRotinaEmGrafo(autor, { rotina: original, modo, catalogo: lido }) {
  const comIA = modo === MODOS_DA_CONVERSAO.IA;

  if (comIA) {
    await exigirTaxaLivre(autor);
  }

  const catalogo = lido ?? (await obterCatalogoDoFluxo(autor.tenantId));
  const { rotina, avisos } = semFerramentasIndisponiveis(original, catalogo);
  const { fluxo, motivo, custoCentavos } = comIA
    ? await converterComIA(autor.tenantId, { rotina, catalogo })
    : { fluxo: null, motivo: null, custoCentavos: null };

  if (fluxo) {
    return {
      grafo: fluxo.grafo,
      origem: ORIGENS_DO_GRAFO.IA,
      motivo: null,
      avisos: [...avisos, ...fluxo.avisos],
      custoCentavos,
    };
  }

  const simples = textoEmGrafo(rotina);

  return {
    // Normalizado (autonomia até o teto da ferramenta), como o validador grava.
    grafo: validarGrafo(simples.grafo, catalogo).grafo ?? simples.grafo,
    origem: ORIGENS_DO_GRAFO.SIMPLES,
    motivo,
    avisos: [...avisos, ...simples.avisos],
    custoCentavos,
  };
}
