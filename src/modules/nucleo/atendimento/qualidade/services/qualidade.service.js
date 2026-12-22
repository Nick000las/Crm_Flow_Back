/**
 * @file Qualidade do número do WhatsApp (S3-D04, PRO-14): trata o webhook
 * `phone_number_quality_update`, lê o `quality_rating` na Graph, conta as recusas de envio das
 * últimas 24 h, decide a pausa dos envios automáticos, avisa o DONO e atende a tela de canais
 * (estado, retomada manual e verificação na hora).
 */
import { loadEnv } from '#core/config/env.js';
import { erroDeConflito, erroNaoEncontrado } from '#core/errors/app-error.js';
import { criarNotificacoes, donosAtivosDoTenant } from '#core/notificacoes/notificacoes.js';
import { featureAtiva } from '#core/tenant/feature-flags.js';
import { moduloAtivo } from '#core/tenant/module-access.js';
import { buscarQualidadeNaGraph } from '#modules/nucleo/atendimento/adapters/posse-do-numero.provider.js';
import { ATENDIMENTO_FEATURES, MODULO_ATENDIMENTO } from '#modules/nucleo/atendimento/constants.js';
import { decifrarTokenDoCanal } from '#modules/nucleo/atendimento/services/canal-token.service.js';

import {
  canaisDaWaba,
  canaisParaVarrer,
  comQualidadeTravada,
  contarSaidasDoCanal,
  gravarQualidade,
  lerCanal,
  lerPausa,
  lerVerificadoEm,
  listarQualidadeDoTenant,
  registrarHistorico,
} from '../adapters/qualidade.repository.js';
import {
  LEITURA_NA_GRAPH,
  NIVEIS_DE_PAUSA,
  NOTIFICACAO_DA_QUALIDADE,
  ORIGENS_DA_QUALIDADE,
  QUALIDADES,
  TAXA_DE_ERRO,
} from '../constants.js';
import {
  errosAltos,
  lerEventoDeQualidade,
  liberacaoDepoisDe,
  nivelDosSinais,
  pausaBarra,
  pausaEfetiva,
  qualidadeDaGraph,
} from '../regras.js';

/**
 * - O tenant sai do banco (`canais.waba_id` + número de exibição), nunca só do payload.
 * - Idempotente: repetir o evento não muda nada; evento mais velho que a leitura aplicada não
 *   sobrescreve (a ordem é pela hora, não pela chegada).
 * - Log só com ids e códigos: nunca token, número ou resposta da Meta.
 *
 * @typedef {import('../adapters/qualidade.repository.js').LinhaDaQualidade} LinhaDaQualidade
 * @typedef {ReturnType<typeof lerEventoDeQualidade>} EventoLido
 */

const PREFIXO_DO_LOG = '[atendimento] qualidade do número';

let graphUrlEmCache = null;

/** Base da Graph (`WHATSAPP_GRAPH_URL`), lida uma vez. */
function urlDaGraph() {
  graphUrlEmCache ??= loadEnv().WHATSAPP_GRAPH_URL;

  return graphUrlEmCache;
}

/** Atendimento contratado e WhatsApp ligado. @param {string} tenantId */
async function atendimentoLigado(tenantId) {
  const [modulo, whatsapp] = await Promise.all([
    moduloAtivo(tenantId, MODULO_ATENDIMENTO),
    featureAtiva(tenantId, ATENDIMENTO_FEATURES.CANAL_WHATSAPP),
  ]);

  return modulo && whatsapp;
}

/**
 * @param {string} motivo
 * @param {Record<string, string | undefined>} ids
 */
function descartar(motivo, ids = {}) {
  const partes = Object.entries(ids)
    .filter(([, valor]) => valor)
    .map(([chave, valor]) => `${chave}=${valor}`);

  console.warn(`${PREFIXO_DO_LOG}: descartado (${motivo}) ${partes.join(' ')}`.trim());

  return { descartado: motivo };
}

/**
 * O `quality_rating` atual na Graph, com o token do canal; `null` se não deu (sem token, sem
 * chave, Meta fora, 4xx). Repetida dentro do intervalo mínimo não chama a Meta (`pulada`).
 *
 * @param {string} tenantId
 * @param {string} canalId
 * @param {Date} agora
 * @returns {Promise<{ qualidade: string | null, consultou: boolean }>}
 */
async function lerQualidadeNaMeta(tenantId, canalId, agora) {
  const ultima = await lerVerificadoEm(tenantId, canalId);

  if (ultima && agora.getTime() - ultima.getTime() < LEITURA_NA_GRAPH.INTERVALO_MINIMO_MS) {
    return { qualidade: null, consultou: false };
  }

  const canal = await lerCanal(tenantId, canalId);

  if (!canal?.tokenCifrado) {
    return { qualidade: null, consultou: false };
  }

  try {
    const { qualityRating } = await buscarQualidadeNaGraph({
      graphUrl: urlDaGraph(),
      phoneNumberId: canal.phoneNumberId,
      token: decifrarTokenDoCanal(canal.tokenCifrado),
      campos: LEITURA_NA_GRAPH.CAMPOS,
    });

    return { qualidade: qualidadeDaGraph(qualityRating), consultou: true };
  } catch (erro) {
    const codigo = /** @type {any} */ (erro)?.detalhes?.status ?? /** @type {any} */ (erro)?.name;

    console.warn(`${PREFIXO_DO_LOG}: Graph não respondeu (canal ${canalId}): ${String(codigo)}`);

    return { qualidade: null, consultou: true };
  }
}

/**
 * O novo estado da linha, dados os sinais. Puro (decisão do caso de uso, aplicada sob trava).
 *
 * @param {LinhaDaQualidade} atual
 * @param {{ agora: Date, graph: { qualidade: string | null, consultou: boolean } | null,
 *   evento: EventoLido, erros: boolean | null }} sinais
 * @returns {{ novo: LinhaDaQualidade, mudouQualidade: boolean, mudouLimite: boolean }}
 */
export function proximoEstado(atual, { agora, graph, evento, erros }) {
  const novo = { ...atual };

  if (graph?.consultou) {
    novo.verificadoEm = agora;
  }

  const posterior = (/** @type {Date} */ quando, /** @type {Date | null} */ ultimo) =>
    !ultimo || quando.getTime() > ultimo.getTime();

  // `UNKNOWN` (sem rating ou `NA`) é ausência de sinal: não libera um número pausado.
  const daGraph = graph?.qualidade !== QUALIDADES.DESCONHECIDA ? graph?.qualidade : null;

  if (daGraph && posterior(agora, atual.qualidadeEm)) {
    novo.qualidade = daGraph;
    novo.qualidadeEm = agora;
    novo.qualidadeOrigem = ORIGENS_DA_QUALIDADE.GRAPH;
  } else if (evento?.qualidadeDoEvento && posterior(evento.eventoEm, atual.qualidadeEm)) {
    novo.qualidade = evento.qualidadeDoEvento;
    novo.qualidadeEm = evento.eventoEm;
    novo.qualidadeOrigem = ORIGENS_DA_QUALIDADE.WEBHOOK;
  }

  if (evento && posterior(evento.eventoEm, atual.limiteEm)) {
    novo.limiteEm = evento.eventoEm;
    novo.ultimoEvento = evento.evento;
    novo.limite = evento.limite ?? atual.limite;
  }

  if (erros !== null && erros !== atual.errosAltos) {
    novo.errosAltos = erros;
    novo.errosEm = agora;
  }

  novo.nivel = nivelDosSinais({ qualidade: novo.qualidade, errosAltos: novo.errosAltos });

  if (novo.nivel !== atual.nivel) {
    novo.nivelDesde = agora;
  }

  novo.liberadoAte = liberacaoDepoisDe(novo.nivel, atual.liberadoAte);

  if (!novo.liberadoAte) {
    novo.liberadoEm = null;
    novo.liberadoPorId = null;
  }

  return {
    novo,
    mudouQualidade: novo.qualidade !== atual.qualidade,
    mudouLimite: novo.limite !== atual.limite,
  };
}

/**
 * Sino do DONO quando a pausa efetiva muda. Falha não derruba quem chamou: o estado já foi
 * gravado.
 *
 * @param {string} tenantId
 * @param {{ canalId: string, nome: string, pausa: string, agora: Date }} aviso
 */
async function avisarDono(tenantId, { canalId, nome, pausa, agora }) {
  try {
    const donos = await donosAtivosDoTenant(tenantId);
    const corpo = NOTIFICACAO_DA_QUALIDADE.CORPOS[pausa].replace('{canal}', nome);

    await criarNotificacoes(
      tenantId,
      donos.map((usuarioId) => ({
        usuarioId,
        modulo: MODULO_ATENDIMENTO,
        tipo: NOTIFICACAO_DA_QUALIDADE.TIPO,
        titulo: NOTIFICACAO_DA_QUALIDADE.TITULOS[pausa],
        corpo,
        dados: { canalId, pausa, rota: NOTIFICACAO_DA_QUALIDADE.ROTA },
        chaveDedup: `${NOTIFICACAO_DA_QUALIDADE.TIPO}:${canalId}:${pausa}:${agora.getTime()}`,
      })),
    );
  } catch {
    console.error(`${PREFIXO_DO_LOG}: aviso falhou (tenant ${tenantId}, canal ${canalId})`);
  }
}

/**
 * Lê os sinais pedidos e aplica sob trava. Avisa o DONO se a pausa efetiva mudou.
 *
 * @param {string} tenantId
 * @param {string} canalId
 * @param {{ agora: Date, lerGraph?: boolean, contarErros?: boolean, evento?: EventoLido }} opcoes
 * @returns {Promise<{ pausa: string, mudou: boolean } | null>}  `null`: canal não é do tenant
 */
async function atualizarQualidade(
  tenantId,
  canalId,
  { agora, lerGraph = false, contarErros = false, evento = null },
) {
  const graph = lerGraph ? await lerQualidadeNaMeta(tenantId, canalId, agora) : null;
  const erros = contarErros
    ? errosAltos(
        await contarSaidasDoCanal(tenantId, canalId, {
          desde: new Date(agora.getTime() - TAXA_DE_ERRO.JANELA_MS),
          codigosDeRecusa: TAXA_DE_ERRO.CODIGOS_DE_RECUSA,
          codigosDeBloqueio: TAXA_DE_ERRO.CODIGOS_DE_BLOQUEIO,
        }),
      )
    : null;

  const resultado = await comQualidadeTravada(tenantId, canalId, async (tx, atual) => {
    if (!atual) {
      return null;
    }

    const { novo, mudouQualidade, mudouLimite } = proximoEstado(atual, {
      agora,
      graph,
      evento,
      erros,
    });

    await gravarQualidade(tx, tenantId, novo);

    if (mudouQualidade || mudouLimite) {
      await registrarHistorico(tx, {
        tenantId,
        canalId,
        rating: novo.qualidade,
        messagingTier: novo.limite,
        capturadoEm: agora,
      });
    }

    return { antes: pausaEfetiva(atual), depois: pausaEfetiva(novo) };
  });

  if (!resultado) {
    return null;
  }

  const mudou = resultado.antes !== resultado.depois;

  if (mudou) {
    const canal = await lerCanal(tenantId, canalId);

    await avisarDono(tenantId, {
      canalId,
      nome: canal?.nome ?? '',
      pausa: resultado.depois,
      agora,
    });
  }

  return { pausa: resultado.depois, mudou };
}

/**
 * Os canais do evento: o número de exibição tem de bater com o do webhook, dentro da WABA. Sem
 * número gravado, vale só se a WABA tem um canal só.
 *
 * @param {{ wabaId: string, telefone: string }} evento
 */
async function canaisDoEvento({ wabaId, telefone }) {
  const canais = await canaisDaWaba(wabaId);
  const certos = canais.filter((canal) => canal.digitos === telefone);

  if (certos.length > 0) {
    return certos;
  }

  return canais.length === 1 && canais[0].digitos === null ? canais : [];
}

/**
 * Um `phone_number_quality_update` (job da fila de entrada). Nunca lança por payload ruim:
 * descarta e registra só ids.
 *
 * @param {{ wabaId?: unknown, eventoEm?: unknown, recebidoEm?: unknown, value?: unknown }} dados
 * @param {{ agora?: Date }} [opcoes]
 * @returns {Promise<{ descartado?: string, atualizados?: number }>}
 */
export async function tratarEventoDeQualidade(dados, { agora = new Date() } = {}) {
  const evento = lerEventoDeQualidade(/** @type {any} */ (dados));

  if (!evento) {
    return descartar('formato');
  }

  const canais = await canaisDoEvento(evento);

  if (canais.length === 0) {
    return descartar('numero_desconhecido', { waba: evento.wabaId });
  }

  let atualizados = 0;

  for (const { tenantId, canalId } of canais) {
    if (!(await atendimentoLigado(tenantId))) {
      continue;
    }

    const feito = await atualizarQualidade(tenantId, canalId, {
      agora,
      lerGraph: true,
      contarErros: true,
      evento,
    });

    atualizados += feito ? 1 : 0;
  }

  return { atualizados };
}

/**
 * Depois de uma saída recusada pela Meta: refaz a conta das 24 h do canal. Nunca lança (quem
 * chama é o envio).
 *
 * @param {string} tenantId
 * @param {string | null | undefined} canalId
 * @param {string | null | undefined} codigo  código do C9 gravado na mensagem
 * @param {{ agora?: Date }} [opcoes]
 */
export async function avaliarErrosDoEnvio(tenantId, canalId, codigo, { agora = new Date() } = {}) {
  if (!canalId || !codigo || !TAXA_DE_ERRO.CODIGOS_DE_RECUSA.includes(codigo)) {
    return;
  }

  try {
    await atualizarQualidade(tenantId, canalId, { agora, contarErros: true });
  } catch {
    console.error(
      `${PREFIXO_DO_LOG}: conta de erros falhou (tenant ${tenantId}, canal ${canalId})`,
    );
  }
}

/**
 * Varredura do worker: relê a qualidade na Graph e a conta de erros de cada canal ativo. É o que
 * faz a retomada automática (a Meta não avisa pelo webhook quando a qualidade volta ao verde).
 *
 * @param {{ agora?: Date }} [opcoes]
 * @returns {Promise<{ canais: number, mudaram: number, falhas: number }>}
 */
export async function varrerQualidade({ agora = new Date() } = {}) {
  const relatorio = { canais: 0, mudaram: 0, falhas: 0 };

  for (const { tenantId, canalId } of await canaisParaVarrer()) {
    try {
      if (!(await atendimentoLigado(tenantId))) {
        continue;
      }

      const feito = await atualizarQualidade(tenantId, canalId, {
        agora,
        lerGraph: true,
        contarErros: true,
      });

      relatorio.canais += 1;
      relatorio.mudaram += feito?.mudou ? 1 : 0;
    } catch {
      relatorio.falhas += 1;
      console.error(`${PREFIXO_DO_LOG}: varredura falhou (tenant ${tenantId}, canal ${canalId})`);
    }
  }

  return relatorio;
}

/**
 * O estado público de um canal (sem token, sem número).
 *
 * @param {LinhaDaQualidade & { nome?: string }} linha
 */
function estadoPublico(linha) {
  return {
    canalId: linha.canalId,
    qualidade: linha.qualidade,
    qualidadeEm: linha.qualidadeEm,
    qualidadeOrigem: linha.qualidadeOrigem,
    limite: linha.limite,
    ultimoEvento: linha.ultimoEvento,
    verificadoEm: linha.verificadoEm,
    errosAltos: linha.errosAltos,
    nivel: linha.nivel,
    nivelDesde: linha.nivelDesde,
    pausa: pausaEfetiva(linha),
    liberadoAte: linha.liberadoAte,
    liberadoEm: linha.liberadoEm,
  };
}

/**
 * A qualidade de todos os canais do tenant (tela de canais).
 *
 * @param {string} tenantId
 */
export async function listarQualidadeDosCanais(tenantId) {
  const linhas = await listarQualidadeDoTenant(tenantId);

  return linhas.map(estadoPublico);
}

/** @param {string} tenantId @param {string} canalId */
async function estadoDoCanal(tenantId, canalId) {
  const linha = (await listarQualidadeDoTenant(tenantId)).find((item) => item.canalId === canalId);

  if (!linha) {
    throw erroNaoEncontrado('Canal não encontrado');
  }

  return estadoPublico(linha);
}

/**
 * Verificar agora (botão da tela): lê a Graph e a conta de erros. Repetido em menos de 1 min
 * devolve o estado gravado sem chamar a Meta.
 *
 * @param {{ tenantId: string }} leitor
 * @param {string} canalId
 * @param {{ agora?: Date }} [opcoes]
 */
export async function verificarQualidadeDoCanal(
  { tenantId },
  canalId,
  { agora = new Date() } = {},
) {
  const feito = await atualizarQualidade(tenantId, canalId, {
    agora,
    lerGraph: true,
    contarErros: true,
  });

  if (!feito) {
    throw erroNaoEncontrado('Canal não encontrado');
  }

  return estadoDoCanal(tenantId, canalId);
}

/**
 * Retomada manual pelo DONO: libera os envios automáticos até o nível atual. Se piorar, pausa de
 * novo; se voltar ao verde, a liberação some. Sem pausa: 409.
 *
 * @param {{ tenantId: string, userId: string }} ator
 * @param {string} canalId
 * @param {{ agora?: Date }} [opcoes]
 */
export async function retomarEnviosAutomaticos(
  { tenantId, userId },
  canalId,
  { agora = new Date() } = {},
) {
  const resultado = await comQualidadeTravada(tenantId, canalId, async (tx, atual) => {
    if (!atual) {
      return 'sem_canal';
    }

    if (pausaEfetiva(atual) === NIVEIS_DE_PAUSA.NENHUMA) {
      return 'sem_pausa';
    }

    await gravarQualidade(tx, tenantId, {
      ...atual,
      liberadoAte: atual.nivel,
      liberadoEm: agora,
      liberadoPorId: userId,
    });

    return 'retomado';
  });

  if (resultado === 'sem_canal') {
    throw erroNaoEncontrado('Canal não encontrado');
  }

  if (resultado === 'sem_pausa') {
    throw erroDeConflito('canalId', 'Os envios automáticos deste canal não estão pausados.');
  }

  console.info(`${PREFIXO_DO_LOG}: retomada manual (tenant ${tenantId}, canal ${canalId})`);

  return estadoDoCanal(tenantId, canalId);
}

/**
 * O envio automático deste tipo está pausado no número? Pelo canal (automação) ou pela conversa
 * (lembrete, aviso da lista de espera). Canal sem linha: liberado.
 *
 * @param {string} tenantId
 * @param {{ canalId?: string | null, conversaId?: string | null, tipo: string,
 *   janelaAberta?: boolean }} envio
 * @returns {Promise<boolean>}
 */
export async function envioAutomaticoPausado(
  tenantId,
  { canalId, conversaId, tipo, janelaAberta },
) {
  const pausa = await lerPausa(tenantId, { canalId, conversaId });

  return pausa ? pausaBarra(pausaEfetiva(pausa), { tipo, janelaAberta }) : false;
}
