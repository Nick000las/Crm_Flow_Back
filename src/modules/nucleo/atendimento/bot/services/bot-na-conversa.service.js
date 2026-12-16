/**
 * @file O bot na conversa (S1-D07, TRA-06, TRA-07, TRA-13): o estado que o inbox mostra (calado
 * por quê), devolver a conversa ao bot e pausar o bot com prazo (modo `desativado`). Avisa o
 * inbox (C12) a cada mudança.
 * @layer service
 */
import { AppError, erroNaoEncontrado } from '#core/errors/app-error.js';
import { featureAtiva } from '#core/tenant/feature-flags.js';
import { listarTenantsAtivosDoModulo } from '#core/tenant/module-access.js';
import { botEstaLigado } from '#modules/nucleo/atendimento/configuracao/services/bot.service.js';
import {
  ATENDIMENTO_FEATURES,
  MODULO_ATENDIMENTO,
  STATUS_DA_CONVERSA,
} from '#modules/nucleo/atendimento/constants.js';
import { modoObservacaoLigado } from '#modules/nucleo/atendimento/ferramentas/services/configuracao.service.js';
import { TIPOS_DE_AVISO } from '#modules/nucleo/atendimento/inbox/tempo-real.publico.js';
import { podeVerConversa } from '#modules/nucleo/atendimento/inbox/visibilidade.js';
import { avisarSemFalhar } from '#modules/nucleo/atendimento/services/avisar-conversa.service.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  devolverConversaAoBot,
  encerrarPausasVencidas,
  encerrarPausaVencida,
  lerBotDaConversa,
  pausarBotNaConversa,
} from '../adapters/bot-na-conversa.repository.js';
import {
  CONFLITOS_DO_BOT_NA_CONVERSA,
  PAPEIS_QUE_MUDAM_O_BOT,
  RETOMADA_DAS_PAUSAS,
} from '../bot-na-conversa.constants.js';
import { acoesDoBot, motivoDoBotCalado } from '../humano-na-conversa.js';
import { quemResponde } from '../quem-responde.js';
import { retomarBotPausadoPorLoop } from './anti-loop.service.js';

/**
 * Regras:
 *
 * - Ler: quem vê a conversa (`podeVerConversa`, EQP-06; MASTER incluso). Devolver e pausar: DONO
 *   e OPERADOR (MASTER só lê: 403). Conversa que o leitor não vê: 404, como inexistente.
 * - Devolver (TRA-06): o "humano na conversa" passa a contar só do corte em diante, a conversa
 *   deixa de aguardar humano, a pausa com prazo acaba (volta o modo de antes) e a pausa do
 *   anti-loop é encerrada. O bot volta a responder na próxima mensagem do cliente; nada é
 *   enviado agora. Pode ser repetido.
 * - Pausar (TRA-13): modo `desativado` com prazo; vencido, volta o modo de antes (na varredura
 *   do worker, a cada minuto, ou antes na próxima leitura do estado; a rodada já trata a vencida
 *   como encerrada). Pausar de novo troca o prazo.
 * - Conversa resolvida: 409 `conversa_resolvida`. `desativado` sem prazo não é pausado: 409
 *   `bot_desativado`.
 *
 * @typedef {{ tenantId: string, userId: string, role: string }} Leitor
 * @typedef {import('../adapters/bot-na-conversa.repository.js').LinhaDoBotNaConversa} Linha
 */

const PREFIXO_DO_LOG = '[atendimento]';
const CONVERSA_NAO_ENCONTRADA = 'Conversa não encontrada';

const MENSAGENS_DO_CONFLITO = Object.freeze({
  [CONFLITOS_DO_BOT_NA_CONVERSA.CONVERSA_RESOLVIDA]:
    'A conversa está encerrada. Reabra-a antes de mexer no bot',
  [CONFLITOS_DO_BOT_NA_CONVERSA.BOT_DESATIVADO]:
    'O bot está desativado nesta conversa e não pode ser pausado',
});

/** @param {string} codigo  `CONFLITOS_DO_BOT_NA_CONVERSA` */
const erroDoBot = (codigo) =>
  new AppError({
    statusCode: HTTP_STATUS.CONFLICT,
    code: ERROR_CODES.RESOURCE_CONFLICT,
    message: MENSAGENS_DO_CONFLITO[codigo],
    details: { codigo },
  });

/** @param {Date | string | null | undefined} data */
const iso = (data) => (data ? new Date(data).toISOString() : null);

/** @param {string | null} id @param {string | null} nome */
const pessoa = (id, nome) => (id ? { id, nome: nome ?? null } : null);

/**
 * @typedef {{ iaLiberada: boolean, botLigado: boolean, observacao: boolean }} SinaisDoTenant
 */

/**
 * Quem responde a conversa (S2-AJ04): campo próprio, separado da etapa do negócio, pela mesma
 * ordem de precedência da rodada do bot (sem as regras da mensagem nem a janela de 24 h).
 *
 * @param {Linha} linha
 * @param {SinaisDoTenant} sinais
 */
function quemRespondeNaConversa(linha, sinais) {
  return quemResponde({
    contatoBloqueado: linha.contatoBloqueado === true,
    conversaResolvida: linha.status === STATUS_DA_CONVERSA.RESOLVIDA,
    modoIa: linha.modoIa,
    pausadoAte: linha.pausadoAte ?? null,
    humanoNaConversa: linha.saidaHumana === true,
    aguardandoHumano: linha.transbordoPendente === true,
    gatilhoDoTransbordo: linha.transbordoGatilho ?? null,
    pausadoPorLoop: linha.pausadoPorLoop === true,
    ...sinais,
  });
}

/**
 * O estado no formato da resposta.
 *
 * @param {string} conversaId
 * @param {Linha} linha
 * @param {boolean} ligado  flag `atendimento.ia` e a chave do bot (geral e do canal, S1-G01)
 * @param {SinaisDoTenant} [sinaisDoTenant]  para `quemResponde`; sem eles, vale `ligado` e sem observação
 */
export function botDaResposta(conversaId, linha, ligado, sinaisDoTenant) {
  const sinais = {
    status: linha.status,
    modoIa: linha.modoIa,
    pausadoAte: linha.pausadoAte ?? null,
    pausadoPorLoop: linha.pausadoPorLoop,
    aguardandoHumano: linha.aguardandoHumano,
    humanoNaConversa: linha.saidaHumana || linha.transbordoPendente,
  };
  const motivo = motivoDoBotCalado(sinais);

  return {
    conversaId,
    ligado,
    modoIa: linha.modoIa,
    calado: motivo !== null,
    motivo,
    pausa: sinais.pausadoAte
      ? {
          ate: iso(sinais.pausadoAte),
          por: pessoa(linha.pausadoPorId, linha.pausadoPorNome),
        }
      : null,
    devolvido: linha.devolvidoEm
      ? { em: iso(linha.devolvidoEm), por: pessoa(linha.devolvidoPorId, linha.devolvidoPorNome) }
      : null,
    aguardandoHumano: linha.aguardandoHumano,
    humanoNaConversa: sinais.humanoNaConversa,
    pausadoPorLoop: linha.pausadoPorLoop,
    ...acoesDoBot(sinais, motivo),
    quemResponde: quemRespondeNaConversa(
      linha,
      sinaisDoTenant ?? { iaLiberada: ligado, botLigado: ligado, observacao: false },
    ),
  };
}

/** @param {Leitor} leitor */
function exigirQuemMuda(leitor) {
  if (!PAPEIS_QUE_MUDAM_O_BOT.includes(leitor.role)) {
    throw new AppError({
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: ERROR_CODES.FORBIDDEN,
      message: 'Seu perfil só pode ver o estado do bot',
    });
  }
}

/**
 * A conversa existe e o leitor a vê; senão 404. A pausa vencida é encerrada antes (e o inbox
 * avisado), para a leitura já vir com o modo de antes.
 *
 * @param {Leitor} leitor
 * @param {string} conversaId
 * @returns {Promise<Linha>}
 */
async function lerVisivel(leitor, conversaId) {
  const { tenantId } = leitor;
  const antes = await lerBotDaConversa(tenantId, conversaId);

  if (!antes || !podeVerConversa({ usuarioId: leitor.userId, papel: leitor.role }, antes)) {
    throw erroNaoEncontrado(CONVERSA_NAO_ENCONTRADA);
  }

  if (await encerrarPausaVencida(tenantId, conversaId)) {
    console.info(
      `${PREFIXO_DO_LOG} pausa do bot venceu: conversa ${conversaId} (tenant ${tenantId})`,
    );

    await avisarSemFalhar(tenantId, conversaId, TIPOS_DE_AVISO.CONVERSA);
  }

  return antes;
}

/**
 * Conversa resolvida (ou que sumiu no meio): 409 `conversa_resolvida`.
 *
 * @param {{ status: string } | null} linha
 */
function exigirAberta(linha) {
  if (!linha || linha.status === STATUS_DA_CONVERSA.RESOLVIDA) {
    throw erroDoBot(CONFLITOS_DO_BOT_NA_CONVERSA.CONVERSA_RESOLVIDA);
  }
}

/**
 * Relê depois de uma ação; a conversa sumiu no meio (retenção): 404.
 *
 * @param {string} tenantId
 * @param {string} conversaId
 */
async function estadoDepois(tenantId, conversaId) {
  const linha = await lerBotDaConversa(tenantId, conversaId);

  if (!linha) {
    throw erroNaoEncontrado(CONVERSA_NAO_ENCONTRADA);
  }

  const iaLiberada = await featureAtiva(tenantId, ATENDIMENTO_FEATURES.IA);
  const botLigado = iaLiberada && (await botEstaLigado(tenantId, linha.canalId));
  const sinais = {
    iaLiberada: iaLiberada === true,
    botLigado: botLigado === true,
    observacao: iaLiberada === true && (await observacaoSemFalhar(tenantId)),
  };

  return { bot: botDaResposta(conversaId, linha, sinais.botLigado, sinais) };
}

/**
 * O modo observação do tenant (S2-A08). Erro na leitura: desligado, como na rodada do bot.
 *
 * @param {string} tenantId
 */
async function observacaoSemFalhar(tenantId) {
  try {
    return (await modoObservacaoLigado(tenantId)) === true;
  } catch {
    console.warn(
      `${PREFIXO_DO_LOG} modo observação não lido no estado do bot (tenant ${tenantId})`,
    );

    return false;
  }
}

/**
 * GET: o estado do bot na conversa.
 *
 * @param {Leitor} leitor
 * @param {string} conversaId
 */
export async function obterBotDaConversa(leitor, conversaId) {
  await lerVisivel(leitor, conversaId);

  return estadoDepois(leitor.tenantId, conversaId);
}

/**
 * POST .../bot/devolver (TRA-06): a conversa volta ao bot.
 *
 * @param {Leitor} leitor
 * @param {string} conversaId
 */
export async function devolverAoBot(leitor, conversaId) {
  exigirQuemMuda(leitor);

  const { tenantId, userId } = leitor;

  exigirAberta(await lerVisivel(leitor, conversaId));

  const devolveu = await devolverConversaAoBot(tenantId, { conversaId, usuarioId: userId });

  if (!devolveu) {
    throw erroDoBot(CONFLITOS_DO_BOT_NA_CONVERSA.CONVERSA_RESOLVIDA);
  }

  // Depois da conversa: se falhar aqui, o anti-loop segue calando o bot (lado seguro).
  await retomarBotPausadoPorLoop({ tenantId, conversaId, usuarioId: userId });

  console.info(
    `${PREFIXO_DO_LOG} conversa devolvida ao bot: conversa ${conversaId} (tenant ${tenantId}) por ${userId}`,
  );

  // "Voltou ao bot" (C12 `transbordo`) e o modo pode ter mudado (fim da pausa: `conversa`).
  await avisarSemFalhar(tenantId, conversaId, TIPOS_DE_AVISO.TRANSBORDO);
  await avisarSemFalhar(tenantId, conversaId, TIPOS_DE_AVISO.CONVERSA);

  return estadoDepois(tenantId, conversaId);
}

/**
 * POST .../bot/pausar com `{ minutos }` (TRA-13): o bot fica calado até o prazo.
 *
 * @param {Leitor} leitor
 * @param {string} conversaId
 * @param {{ minutos: number }} entrada
 */
export async function pausarBot(leitor, conversaId, { minutos }) {
  exigirQuemMuda(leitor);

  const { tenantId, userId } = leitor;
  const atual = await lerVisivel(leitor, conversaId);

  exigirAberta(atual);

  const pausou = await pausarBotNaConversa(tenantId, { conversaId, usuarioId: userId, minutos });

  if (!pausou) {
    exigirAberta(await lerBotDaConversa(tenantId, conversaId));

    throw erroDoBot(CONFLITOS_DO_BOT_NA_CONVERSA.BOT_DESATIVADO);
  }

  console.info(
    `${PREFIXO_DO_LOG} bot pausado na conversa: conversa ${conversaId} (tenant ${tenantId}) por ${userId}, ${minutos} min`,
  );

  await avisarSemFalhar(tenantId, conversaId, TIPOS_DE_AVISO.CONVERSA);

  return estadoDepois(tenantId, conversaId);
}

/**
 * Varredura do worker: a pausa vencida volta ao modo de antes sem esperar alguém abrir a
 * conversa, para o inbox, o prazo de aprovação e a inatividade verem o modo certo. Avisa o
 * inbox de cada conversa. Um tenant que falha não para os outros.
 *
 * @returns {Promise<{ retomadas: number, falhas: number }>}
 */
export async function retomarPausasVencidas() {
  const total = { retomadas: 0, falhas: 0 };

  for (const { tenantId } of await listarTenantsAtivosDoModulo(MODULO_ATENDIMENTO)) {
    try {
      const conversas = await encerrarPausasVencidas(tenantId, RETOMADA_DAS_PAUSAS.LOTE);

      for (const conversaId of conversas) {
        await avisarSemFalhar(tenantId, conversaId, TIPOS_DE_AVISO.CONVERSA);
      }

      total.retomadas += conversas.length;
    } catch {
      total.falhas += 1;
      console.warn(`${PREFIXO_DO_LOG} retomada das pausas: tenant ${tenantId} falhou`);
    }
  }

  return total;
}
