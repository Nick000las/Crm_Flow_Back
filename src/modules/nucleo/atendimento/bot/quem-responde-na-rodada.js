/**
 * @file Quem responde na rodada do bot (S2-AJ04): monta o contexto de `quemResponde` a partir da
 * situação lida pela rodada e traduz a regra aplicada no motivo da rodada ignorada (os códigos de
 * sempre, `MOTIVOS_PARA_IGNORAR`). Funções puras; a leitura dos sinais fica no orquestrador.
 */
import { DIRECOES_DA_MENSAGEM, STATUS_DA_CONVERSA } from '#modules/nucleo/atendimento/constants.js';

import { DECISOES_DO_BOT, MOTIVOS_PARA_IGNORAR } from './constants.js';
import { MOTIVO_BOT_PAUSADO_POR_LOOP } from './protecao/constants.js';
import { quemResponde, REGRAS_DE_QUEM_RESPONDE as R } from './quem-responde.js';

/**
 * @typedef {import('./adapters/rodadas.repository.js').SituacaoDaRodada} SituacaoDaRodada
 * @typedef {{ iaLiberada: boolean, botLigado: boolean, observacao: boolean,
 *   pausadoPorLoop: boolean }} SinaisDoTenant
 */

/**
 * Os sinais do tenant que deixam a conversa com o bot. A rodada decide primeiro com eles: se uma
 * regra de cima (mensagem ou conversa) já cala o bot, os sinais reais nem são lidos.
 *
 * @type {Readonly<SinaisDoTenant>}
 */
export const SINAIS_FAVORAVEIS = Object.freeze({
  iaLiberada: true,
  botLigado: true,
  observacao: false,
  pausadoPorLoop: false,
});

/** Regra de quem responde → motivo da rodada ignorada. Observação e bot: a rodada abre. */
const IGNORAR_PELA_REGRA = Object.freeze({
  [R.CONTATO_BLOQUEADO]: MOTIVOS_PARA_IGNORAR.CONTATO_BLOQUEADO,
  [R.NAO_E_ENTRADA]: MOTIVOS_PARA_IGNORAR.NAO_E_ENTRADA,
  [R.SEM_TEXTO]: MOTIVOS_PARA_IGNORAR.SEM_TEXTO,
  [R.CONVERSA_RESOLVIDA]: MOTIVOS_PARA_IGNORAR.CONVERSA_RESOLVIDA,
  [R.PAUSA_MANUAL]: MOTIVOS_PARA_IGNORAR.BOT_PAUSADO,
  [R.BOT_DESATIVADO_NA_CONVERSA]: MOTIVOS_PARA_IGNORAR.BOT_PAUSADO,
  [R.HUMANO_NA_CONVERSA]: MOTIVOS_PARA_IGNORAR.CONVERSA_COM_HUMANO,
  [R.AGUARDANDO_HUMANO]: MOTIVOS_PARA_IGNORAR.CONVERSA_COM_HUMANO,
  [R.ETAPA_PARAR_BOT]: MOTIVOS_PARA_IGNORAR.CONVERSA_COM_HUMANO,
  [R.JANELA_FECHADA]: MOTIVOS_PARA_IGNORAR.JANELA_FECHADA,
  [R.MENSAGEM_SUPERADA]: MOTIVOS_PARA_IGNORAR.MENSAGEM_SUPERADA,
  [R.RAJADA_JA_RESPONDIDA]: MOTIVOS_PARA_IGNORAR.RAJADA_JA_RESPONDIDA,
  [R.IA_DESLIGADA]: MOTIVOS_PARA_IGNORAR.IA_DESLIGADA,
  [R.BOT_DESLIGADO]: MOTIVOS_PARA_IGNORAR.BOT_DESLIGADO,
  [R.PAUSADO_POR_LOOP]: MOTIVO_BOT_PAUSADO_POR_LOOP,
});

/**
 * Transbordo pendente (TRA-07). Situação sem o sinal (simulador e leituras antigas): vale a última
 * rodada ter transbordado, que é o lado conservador.
 *
 * @param {SituacaoDaRodada} situacao
 */
function transbordoPendente(situacao) {
  if (typeof situacao.transbordoPendente === 'boolean') {
    return situacao.transbordoPendente;
  }

  return situacao.ultimaDecisao === DECISOES_DO_BOT.TRANSBORDAR;
}

/**
 * O contexto de `quemResponde` na rodada.
 *
 * @param {SituacaoDaRodada & { transbordoGatilho?: string | null }} situacao
 * @param {Date} agora
 * @param {SinaisDoTenant} sinais
 * @returns {import('./quem-responde.js').ContextoDeQuemResponde}
 */
export function contextoDaRodada(situacao, agora, sinais) {
  const { mensagem, conversa } = situacao;
  const janela = conversa.janelaExpiraEm ? new Date(conversa.janelaExpiraEm) : null;

  return {
    mensagem: {
      entrada: mensagem.direcao === DIRECOES_DA_MENSAGEM.ENTRADA,
      temTexto: Boolean(mensagem.texto),
      superada: Boolean(situacao.haEntradaMaisNova),
      rajadaJaRespondida: Boolean(situacao.rajadaJaRespondida),
    },
    contatoBloqueado: situacao.contatoBloqueado === true,
    conversaResolvida: conversa.status === STATUS_DA_CONVERSA.RESOLVIDA,
    modoIa: conversa.modoIa,
    humanoNaConversa: Boolean(situacao.ultimaSaidaManual),
    aguardandoHumano: transbordoPendente(situacao),
    gatilhoDoTransbordo: situacao.transbordoGatilho ?? null,
    janelaAberta: janela !== null && janela.getTime() > agora.getTime(),
    ...sinais,
  };
}

/**
 * Quem responde a mensagem da rodada.
 *
 * @param {SituacaoDaRodada} situacao
 * @param {Date} agora
 * @param {SinaisDoTenant} [sinais]  sem eles, os favoráveis (só as regras da mensagem e da conversa)
 */
export function quemRespondeNaRodada(situacao, agora, sinais = SINAIS_FAVORAVEIS) {
  return quemResponde(contextoDaRodada(situacao, agora, sinais));
}

/**
 * Por que a rodada não abre; `null` se abre. Áudio recente sem transcrição vem por último: é o
 * único motivo que não cala a rodada de vez (ela se adia; R-27).
 *
 * @param {SituacaoDaRodada} situacao
 * @param {import('./quem-responde.js').QuemResponde} quem
 * @returns {string | null}
 */
export function motivoDaRodadaIgnorada(situacao, quem) {
  const motivo = IGNORAR_PELA_REGRA[quem.regraAplicada];

  if (motivo) {
    return motivo;
  }

  return situacao.audioSemTranscricao ? MOTIVOS_PARA_IGNORAR.AGUARDANDO_TRANSCRICAO : null;
}
