/**
 * @file Quem responde a conversa (S2-AJ04): função pura com a ORDEM DE PRECEDÊNCIA única entre
 * as regras que calam o bot. A etapa do negócio (CRM) e quem responde (Atendimento) são conceitos
 * independentes: a etapa só entra aqui pelo transbordo que o gatilho "parar o bot" gerou ao uma
 * PESSOA mover o card (C15 v0, decisão 7); a etapa em si, a rotina e a autonomia não decidem quem
 * responde. Usada pela rodada do bot (orquestrador) e pelo estado do bot na conversa (inbox).
 */
import { MODOS_DA_IA } from '#modules/nucleo/atendimento/constants.js';

/** Quem responde a próxima mensagem do cliente. */
export const QUEM_RESPONDE = Object.freeze({
  BOT: 'bot',
  HUMANO: 'humano',
  /** Nenhuma resposta é devida a esta mensagem (outra rodada responde, ou conversa encerrada). */
  NINGUEM: 'ninguem',
});

/** A regra que decidiu (`regraAplicada`). Ids estáveis: o front traduz cada uma. */
export const REGRAS_DE_QUEM_RESPONDE = Object.freeze({
  CONTATO_BLOQUEADO: 'contato_bloqueado',
  NAO_E_ENTRADA: 'nao_e_entrada',
  SEM_TEXTO: 'sem_texto',
  CONVERSA_RESOLVIDA: 'conversa_resolvida',
  PAUSA_MANUAL: 'pausa_manual',
  BOT_DESATIVADO_NA_CONVERSA: 'bot_desativado_na_conversa',
  HUMANO_NA_CONVERSA: 'humano_na_conversa',
  AGUARDANDO_HUMANO: 'aguardando_humano',
  ETAPA_PARAR_BOT: 'etapa_parar_bot',
  JANELA_FECHADA: 'janela_fechada',
  MENSAGEM_SUPERADA: 'mensagem_superada',
  RAJADA_JA_RESPONDIDA: 'rajada_ja_respondida',
  IA_DESLIGADA: 'ia_desligada',
  BOT_DESLIGADO: 'bot_desligado',
  PAUSADO_POR_LOOP: 'pausado_por_loop',
  OBSERVACAO: 'observacao',
  BOT_EM_SOMBRA: 'bot_em_sombra',
  BOT_ATIVO: 'bot_ativo',
});

/** `transbordo_gatilho` do transbordo gerado ao entrar numa etapa que para o bot (0135). */
const GATILHO_DA_ETAPA = 'etapa';

const R = REGRAS_DE_QUEM_RESPONDE;
const { BOT, HUMANO, NINGUEM } = QUEM_RESPONDE;

/**
 * @typedef {object} MensagemDaRodada  só na rodada do bot; o estado da conversa não a tem
 * @property {boolean} entrada  a mensagem é do cliente
 * @property {boolean} temTexto  texto ou transcrição
 * @property {boolean} [superada]  outra mensagem com texto chegou depois
 * @property {boolean} [rajadaJaRespondida]  outra rodada já leu esta mensagem (R-27)
 *
 * @typedef {object} ContextoDeQuemResponde
 * @property {MensagemDaRodada} [mensagem]
 * @property {boolean} [contatoBloqueado]  S2-G08: o contato foi bloqueado; o bot e as automações calam
 * @property {boolean} [conversaResolvida]
 * @property {string} [modoIa]  `autopilot`, `shadow` ou `desativado` (o modo em vigor)
 * @property {Date | string | null} [pausadoAte]  prazo da pausa manual ainda valendo (TRA-13)
 * @property {boolean} [humanoNaConversa]  uma pessoa respondeu depois da última devolução
 * @property {boolean} [aguardandoHumano]  transbordo pendente (S1-D04)
 * @property {string | null} [gatilhoDoTransbordo]  `etapa` = o gatilho "parar o bot" (C15 v0)
 * @property {boolean} [janelaAberta]  janela de 24 h; ausente = não avaliada
 * @property {boolean} [iaLiberada]  flag `atendimento.ia`; só `false` cala
 * @property {boolean} [botLigado]  chave geral e do canal (S1-G01); só `false` cala
 * @property {boolean} [observacao]  modo observação do tenant (S2-A08)
 * @property {boolean} [pausadoPorLoop]  anti-loop (S1-C11)
 * @property {boolean} [etapaParaOBot]  informativo: o negócio está numa etapa marcada. NÃO cala
 * @property {boolean} [rotinaEmAndamento]  informativo: NÃO decide quem responde
 * @property {string} [autonomia]  informativo: decide o que o bot faz, não se ele responde
 *
 * @typedef {object} QuemResponde
 * @property {'bot' | 'humano' | 'ninguem'} responde
 * @property {string} motivo  em linguagem simples
 * @property {string} regraAplicada  `REGRAS_DE_QUEM_RESPONDE`
 * @property {boolean} observa  o bot pensa e registra o que faria, sem enviar (modo observação)
 */

/** @param {ContextoDeQuemResponde} c */
const aguardandoPorEtapa = (c) =>
  c.aguardandoHumano === true && c.gatilhoDoTransbordo === GATILHO_DA_ETAPA;

/** @param {ContextoDeQuemResponde} c */
const pausadoNaConversa = (c) => c.modoIa === MODOS_DA_IA.DESATIVADO;

/**
 * As regras, NA ORDEM DE PRECEDÊNCIA: a primeira que vale decide. Única fonte da ordem (a doc e
 * os testes leem `ORDEM_DE_PRECEDENCIA`). A ordem é a que o orquestrador já seguia antes do
 * S2-AJ04, para não mudar o comportamento: primeiro a mensagem, depois a conversa e por último o
 * tenant (as regras do tenant calam o bot do mesmo jeito; a ordem só escolhe o motivo exibido).
 *
 * @type {ReadonlyArray<{ regra: string, responde: 'bot' | 'humano' | 'ninguem', motivo: string,
 *   vale: (c: ContextoDeQuemResponde) => boolean }>}
 */
const REGRAS = Object.freeze([
  {
    // S2-G08: bloqueado vence tudo do bot e das automações. A equipe continua podendo atender
    // à mão (`responde: humano`); só o que sai sem uma pessoa fica calado.
    regra: R.CONTATO_BLOQUEADO,
    responde: HUMANO,
    motivo: 'O contato está bloqueado: o bot e as automações não respondem.',
    vale: (c) => c.contatoBloqueado === true,
  },
  {
    regra: R.NAO_E_ENTRADA,
    responde: NINGUEM,
    motivo: 'A mensagem não é do cliente.',
    vale: (c) => Boolean(c.mensagem) && c.mensagem?.entrada !== true,
  },
  {
    regra: R.SEM_TEXTO,
    responde: NINGUEM,
    motivo: 'A mensagem não tem texto; a próxima com texto é respondida.',
    vale: (c) => Boolean(c.mensagem) && c.mensagem?.temTexto !== true,
  },
  {
    regra: R.CONVERSA_RESOLVIDA,
    responde: NINGUEM,
    motivo: 'A conversa está encerrada.',
    vale: (c) => c.conversaResolvida === true,
  },
  {
    regra: R.PAUSA_MANUAL,
    responde: HUMANO,
    motivo: 'Uma pessoa pausou o bot nesta conversa.',
    vale: (c) => pausadoNaConversa(c) && Boolean(c.pausadoAte),
  },
  {
    regra: R.BOT_DESATIVADO_NA_CONVERSA,
    responde: HUMANO,
    motivo: 'O bot está desativado nesta conversa.',
    vale: pausadoNaConversa,
  },
  {
    regra: R.HUMANO_NA_CONVERSA,
    responde: HUMANO,
    motivo: 'Uma pessoa da equipe já respondeu nesta conversa.',
    vale: (c) => c.humanoNaConversa === true,
  },
  {
    regra: R.AGUARDANDO_HUMANO,
    responde: HUMANO,
    motivo: 'A conversa foi passada para a equipe e aguarda uma pessoa.',
    vale: (c) => c.aguardandoHumano === true && !aguardandoPorEtapa(c),
  },
  {
    regra: R.ETAPA_PARAR_BOT,
    responde: HUMANO,
    motivo: 'O negócio entrou numa etapa do funil que para o bot.',
    vale: aguardandoPorEtapa,
  },
  {
    regra: R.JANELA_FECHADA,
    responde: HUMANO,
    motivo: 'Passaram 24 horas da última mensagem do cliente: só a equipe, com modelo aprovado.',
    vale: (c) => c.janelaAberta === false,
  },
  {
    regra: R.MENSAGEM_SUPERADA,
    responde: NINGUEM,
    motivo: 'O cliente mandou outra mensagem depois; ela é respondida junto.',
    vale: (c) => c.mensagem?.superada === true,
  },
  {
    regra: R.RAJADA_JA_RESPONDIDA,
    responde: NINGUEM,
    motivo: 'Outra resposta do bot já cobre esta mensagem.',
    vale: (c) => c.mensagem?.rajadaJaRespondida === true,
  },
  {
    regra: R.IA_DESLIGADA,
    responde: HUMANO,
    motivo: 'O bot não está liberado para esta empresa.',
    vale: (c) => c.iaLiberada === false,
  },
  {
    // O modo observação vale com o bot desligado (S2-A08: é o jeito de avaliar antes de ligar).
    regra: R.BOT_DESLIGADO,
    responde: HUMANO,
    motivo: 'O bot está desligado (no geral ou neste canal).',
    vale: (c) => c.botLigado === false && c.observacao !== true,
  },
  {
    regra: R.PAUSADO_POR_LOOP,
    responde: HUMANO,
    motivo: 'O bot parou por mensagens repetidas (proteção contra loop).',
    vale: (c) => c.pausadoPorLoop === true,
  },
  {
    regra: R.OBSERVACAO,
    responde: HUMANO,
    motivo: 'Modo observação: o bot só registra o que responderia; a equipe responde.',
    vale: (c) => c.observacao === true,
  },
  {
    regra: R.BOT_EM_SOMBRA,
    responde: BOT,
    motivo: 'O bot escreve a resposta e a equipe aprova antes de sair.',
    vale: (c) => c.modoIa === MODOS_DA_IA.SHADOW,
  },
  {
    regra: R.BOT_ATIVO,
    responde: BOT,
    motivo: 'O bot responde sozinho.',
    vale: () => true,
  },
]);

/** As regras na ordem em que são conferidas (a primeira que vale decide). */
export const ORDEM_DE_PRECEDENCIA = Object.freeze(REGRAS.map(({ regra }) => regra));

/**
 * Quem responde a conversa e por quê. Pura: só lê o contexto. Sinal ausente não cala o bot
 * (`iaLiberada`, `botLigado` e `janelaAberta` só calam com `false`; os demais só com `true`).
 *
 * @param {ContextoDeQuemResponde} contexto
 * @returns {QuemResponde}
 */
export function quemResponde(contexto) {
  const c = contexto ?? {};
  const aplicada = /** @type {(typeof REGRAS)[number]} */ (REGRAS.find((item) => item.vale(c)));

  return {
    responde: aplicada.responde,
    motivo: aplicada.motivo,
    regraAplicada: aplicada.regra,
    observa: aplicada.regra === R.OBSERVACAO,
  };
}
