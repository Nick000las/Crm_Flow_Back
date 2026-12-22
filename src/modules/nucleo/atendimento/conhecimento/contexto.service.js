/**
 * @file Monta o contexto do negócio (C11) numa leitura só, com cache de 300 s e invalidação.
 * @layer service
 */
import { createHash } from 'node:crypto';

import { cacheDel, lerComCache } from '#core/cache/cache.js';
import { featureAtiva } from '#core/tenant/feature-flags.js';
import { lerPromessasProibidas } from '#modules/nucleo/atendimento/configuracao/adapters/promessas.repository.js';
import { lerTextosAutomaticos } from '#modules/nucleo/atendimento/configuracao/adapters/textos-automaticos.repository.js';
import { FUSO_HORARIO_PADRAO } from '#shared/constants/index.js';

import { ATENDIMENTO_FEATURES } from '../constants.js';
import { lerBaseDeConhecimento } from './adapters/conhecimento.repository.js';
import { lerHorarioGravado } from './adapters/horario.repository.js';
import { camposQueOBotColeta } from './campos-do-crm.js';
import { expandirFeriados } from './feriados.js';
import { partesNoFuso } from './horario.js';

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
 *   promessasProibidas: string[],
 *   campos: import('./campos-do-crm.js').CampoDoContexto[],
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
 * @param {string} [extra]  marca do horário, dos feriados e dos campos a coletar
 */
function calcularVersao(atualizadoEm, faq, dadosFixos, extra = '') {
  return createHash('sha256')
    .update(`${atualizadoEm ?? ''}|${faq}|${dadosFixos}|${extra}`)
    .digest('hex')
    .slice(0, TAMANHO_DA_VERSAO);
}

/**
 * Persona do banco (nome e tom, S1-G04) sobre o padrão do C11: usarEmoji e o aviso ficam no padrão.
 *
 * @param {{ nomeAssistente: string, tom: string } | null} gravada
 * @returns {ContextoDoNegocio['persona']}
 */
function personaDoContexto(gravada) {
  return gravada ? { ...PERSONA_PADRAO, ...gravada } : { ...PERSONA_PADRAO };
}

/**
 * Os três textos do dono (S1-C09, 0085); vazio ou sem linha = `null` (desligado).
 *
 * @param {Awaited<ReturnType<typeof lerTextosAutomaticos>>} gravados
 * @returns {ContextoDoNegocio['mensagens']}
 */
function mensagensDoContexto(gravados) {
  return {
    boasVindas: gravados?.boasVindas || null,
    foraDoHorario: gravados?.foraDoHorario || null,
    encerramento: gravados?.inatividade || null,
  };
}

/**
 * @param {ContextoDoNegocio['persona']} persona
 * @returns {Omit<
 *   ContextoDoNegocio,
 *   | 'versao'
 *   | 'geradoEm'
 *   | 'empresa'
 *   | 'faq'
 *   | 'dadosFixos'
 *   | 'instrucoes'
 *   | 'campos'
 *   | 'promessasProibidas'
 * >}
 */
function partesComPadrao(persona) {
  return { persona, horario: null, mensagens: mensagensDoContexto(null) };
}

/** Contexto com a flag desligada: válido, vazio e com a persona padrão (nunca erro). */
function contextoVazio() {
  return {
    versao: VERSAO_SEM_BASE,
    geradoEm: new Date().toISOString(),
    empresa: { nome: '', fuso: FUSO_HORARIO_PADRAO },
    faq: [],
    dadosFixos: [],
    instrucoes: '',
    promessasProibidas: [],
    campos: [],
    ...partesComPadrao(personaDoContexto(null)),
  };
}

/**
 * Horário da empresa no fuso do tenant; `null` sem nenhum intervalo cadastrado. Os feriados
 * de repetição anual já saem expandidos em datas (de ontem até daqui a 366 dias).
 *
 * @param {import('./adapters/horario.repository.js').HorarioGravado} gravado
 * @param {string} fuso
 * @param {Date} agora
 * @returns {HorarioDeAtendimento | null}
 */
export function montarHorario(gravado, fuso, agora) {
  if (gravado.intervalos.length === 0) {
    return null;
  }

  const porDia = new Map();

  for (const { dia, inicio, fim } of gravado.intervalos) {
    porDia.set(dia, [...(porDia.get(dia) ?? []), { inicio, fim }]);
  }

  return {
    fuso,
    semana: [...porDia.entries()].map(([dia, intervalos]) => ({ dia, intervalos })),
    feriados: expandirFeriados(gravado.feriados, partesNoFuso(agora, fuso).data),
  };
}

/**
 * No cache, `camposMarcados` é só o que o dono marcou: o recorte pelo CRM é a cada leitura.
 *
 * @typedef {Omit<ContextoDoNegocio, 'campos'> & {
 *   camposMarcados?: import('./campos-do-crm.js').CampoConfigurado[],
 * }} ContextoEmCache
 *
 * @param {string} tenantId
 * @returns {Promise<ContextoEmCache>}
 */
async function montarContexto(tenantId) {
  const [base, horarioGravado, textos, promessasProibidas] = await Promise.all([
    lerBaseDeConhecimento(tenantId),
    lerHorarioGravado(tenantId),
    lerTextosAutomaticos(tenantId),
    lerPromessasProibidas(tenantId),
  ]);
  const empresa = base.empresa ?? { nome: '', fuso: FUSO_HORARIO_PADRAO };
  const agora = new Date();
  const marcaDoHorario = `${horarioGravado.atualizadoEm ?? ''}:${horarioGravado.intervalos.length}:${horarioGravado.feriados.length}`;
  const camposMarcados = base.camposMarcados ?? [];
  const marcaDosCampos = camposMarcados.map((c) => `${c.chave}:${c.obrigatorio}`).join(',');

  const marcaDosTextos = textos ? `|${new Date(textos.atualizadoEm ?? 0).toISOString()}` : '';
  // S1-C07: a própria lista entra na versão (trocar um termo muda a versão).
  const marcaDasPromessas = promessasProibidas.length ? `|${promessasProibidas.join('\n')}` : '';

  return {
    versao: calcularVersao(
      base.atualizadoEm,
      base.faq.length,
      base.dadosFixos.length,
      `${marcaDoHorario}|${marcaDosCampos}${marcaDosTextos}${marcaDasPromessas}`,
    ),
    geradoEm: agora.toISOString(),
    empresa,
    faq: base.faq,
    dadosFixos: base.dadosFixos,
    instrucoes: base.instrucoes,
    promessasProibidas,
    camposMarcados,
    ...partesComPadrao(personaDoContexto(base.persona)),
    horario: montarHorario(horarioGravado, empresa.fuso, agora),
    mensagens: mensagensDoContexto(textos),
  };
}

/**
 * Contexto do negócio para o bot: FAQ ativa, dados fixos, persona, instruções, promessas
 * proibidas do dono (S1-C07), horário e mensagens. Cache por tenant (300 s); Redis fora vira leitura do banco. Flag `atendimento.ia`
 * desligada: contexto vazio, sem tocar o banco. Só lança se o banco cair com o cache vazio.
 * A flag fica fora do cache do contexto para desligar valer na hora; pelo mesmo motivo, os
 * campos a coletar (CFG-05) são conferidos no CRM a cada leitura: revogar vale sem esperar.
 *
 * @param {string} tenantId
 * @returns {Promise<ContextoDoNegocio>}
 */
export async function obterContextoDoNegocio(tenantId) {
  if (!(await featureAtiva(tenantId, ATENDIMENTO_FEATURES.IA))) {
    return contextoVazio();
  }

  const { camposMarcados = [], ...contexto } = await lerComCache(
    chaveDoContexto(tenantId),
    TTL_DO_CONTEXTO_SEGUNDOS,
    () => montarContexto(tenantId),
  );

  return { ...contexto, campos: await camposQueOBotColeta(tenantId, camposMarcados) };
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
