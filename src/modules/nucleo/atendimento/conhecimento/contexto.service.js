/**
 * @file Monta o contexto do negócio (C11) numa leitura só, com cache de 300 s e invalidação.
 * @layer service
 */
import { createHash } from 'node:crypto';

import { cacheDel, lerComCache } from '#core/cache/cache.js';
import { featureAtiva } from '#core/tenant/feature-flags.js';
import { FUSO_HORARIO_PADRAO } from '#shared/constants/index.js';

import { ATENDIMENTO_FEATURES } from '../constants.js';
import { lerBaseDeConhecimento } from './adapters/conhecimento.repository.js';

/**
 * @typedef {import('./horario.js').HorarioDeAtendimento} HorarioDeAtendimento
 * @typedef {{
 *   versao: string,
 *   geradoEm: string,
 *   empresa: { nome: string, fuso: string },
 *   persona: {
 *     nomeAssistente: string,
 *     tom: 'formal' | 'neutro' | 'descontraido',
 *     usarEmoji: boolean,
 *     avisoAssistenteVirtual: string,
 *   },
 *   instrucoes: string,
 *   faq: { id: string, pergunta: string, resposta: string }[],
 *   dadosFixos: { id: string, rotulo: string, valor: string }[],
 *   horario: HorarioDeAtendimento | null,
 *   mensagens: { boasVindas: string | null, foraDoHorario: string | null, encerramento: string | null },
 * }} ContextoDoNegocio
 */

export const TTL_DO_CONTEXTO_SEGUNDOS = 300;

/** Persona padrão do contrato C11 (RESP-01/02/03). */
export const PERSONA_PADRAO = Object.freeze({
  nomeAssistente: 'Assistente',
  tom: /** @type {const} */ ('neutro'),
  usarEmoji: false,
  avisoAssistenteVirtual: 'Sou o assistente virtual da empresa.',
});

const VERSAO_SEM_BASE = 'sem-base';
const TAMANHO_DA_VERSAO = 12;

/** @param {string} tenantId */
export const chaveDoContexto = (tenantId) => `atendimento:contexto:${tenantId}`;

/**
 * Hash curto de "maior updated_at + contagens": muda a cada edição (inclui apagar item).
 *
 * @param {string | null} atualizadoEm
 * @param {number} faq
 * @param {number} dadosFixos
 */
function calcularVersao(atualizadoEm, faq, dadosFixos) {
  return createHash('sha256')
    .update(`${atualizadoEm ?? ''}|${faq}|${dadosFixos}`)
    .digest('hex')
    .slice(0, TAMANHO_DA_VERSAO);
}

/** @returns {Omit<ContextoDoNegocio, 'versao' | 'geradoEm' | 'empresa' | 'faq' | 'dadosFixos'>} */
function partesComPadrao() {
  // Pendência: persona (0063, S1-G04), instruções (S1-G02), horário e feriados (0064, S1-G05)
  // e mensagens (0085, S1-C09) ainda não têm tabela; cada tarefa troca o padrão pela leitura
  // dentro de `lerBaseDeConhecimento` e passa a chamar `invalidarContextoDoNegocio` ao gravar.
  return {
    persona: { ...PERSONA_PADRAO },
    instrucoes: '',
    horario: null,
    mensagens: { boasVindas: null, foraDoHorario: null, encerramento: null },
  };
}

/** Contexto com a flag desligada: válido, vazio e com a persona padrão (nunca erro). */
function contextoVazio() {
  return {
    versao: VERSAO_SEM_BASE,
    geradoEm: new Date().toISOString(),
    empresa: { nome: '', fuso: FUSO_HORARIO_PADRAO },
    faq: [],
    dadosFixos: [],
    ...partesComPadrao(),
  };
}

/**
 * @param {string} tenantId
 * @returns {Promise<ContextoDoNegocio>}
 */
async function montarContexto(tenantId) {
  const base = await lerBaseDeConhecimento(tenantId);

  return {
    versao: calcularVersao(base.atualizadoEm, base.faq.length, base.dadosFixos.length),
    geradoEm: new Date().toISOString(),
    empresa: base.empresa ?? { nome: '', fuso: FUSO_HORARIO_PADRAO },
    faq: base.faq,
    dadosFixos: base.dadosFixos,
    ...partesComPadrao(),
  };
}

/**
 * Contexto do negócio para o bot: FAQ ativa, dados fixos, persona, instruções, horário e
 * mensagens. Cache por tenant (300 s); Redis fora vira leitura do banco. Flag `atendimento.ia`
 * desligada: contexto vazio, sem tocar o banco. Só lança se o banco cair com o cache vazio.
 * A flag fica fora do cache do contexto para desligar valer na hora.
 *
 * @param {string} tenantId
 * @returns {Promise<ContextoDoNegocio>}
 */
export async function obterContextoDoNegocio(tenantId) {
  if (!(await featureAtiva(tenantId, ATENDIMENTO_FEATURES.IA))) {
    return contextoVazio();
  }

  return lerComCache(chaveDoContexto(tenantId), TTL_DO_CONTEXTO_SEGUNDOS, () =>
    montarContexto(tenantId),
  );
}

/**
 * Chamado por todo service que grava algo do contexto, depois do commit. Nunca lança: o TTL
 * limita o atraso se a chave não for apagada.
 *
 * @param {string} tenantId
 * @returns {Promise<void>}
 */
export async function invalidarContextoDoNegocio(tenantId) {
  try {
    await cacheDel(chaveDoContexto(tenantId));
  } catch {
    // sem log de conteúdo; o TTL de 300 s cobre
  }
}
