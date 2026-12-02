/**
 * @file Notificações in-app (sino) para eventos dos pipelines comercial e de atendimento.
 * @layer service
 */
import { criarNotificacoes, donosAtivosDoTenant } from '#core/notificacoes/notificacoes.js';

import { NOTIFICACOES_PIPELINE } from '../constants/oportunidades.js';
import { TIPOS_PIPELINE } from '../constants/pipelines.js';

/** @param {string | null | undefined} nome */
function nomeDoLead(nome) {
  return nome?.trim() || 'Lead sem nome';
}

/** @param {string | null | undefined} nome */
function nomeDoPipeline(nome) {
  return nome?.trim() || 'Pipeline';
}

/** @param {unknown} valor */
function carimboDeVersao(valor) {
  if (valor instanceof Date) {
    return String(valor.getTime());
  }

  if (typeof valor === 'string' && valor) {
    const ms = Date.parse(valor);

    return Number.isNaN(ms) ? valor : String(ms);
  }

  return String(Date.now());
}

/** @returns {{ atendimentosCriados: any[], atendimentosReabertos: any[], leadNome: string | null }} */
export function criarColetorDeEfeitos() {
  return { atendimentosCriados: [], atendimentosReabertos: [], leadNome: null };
}

/**
 * Resolve quem deve receber avisos de atendimento: o responsável quando houver;
 * caso contrário, os donos ativos do tenant (nunca quem disparou a ação).
 *
 * @param {string} tenantId
 * @param {string | null | undefined} responsavelId
 * @param {string | null | undefined} autorId
 * @param {{ cache: string[] | null }} donosCache
 * @returns {Promise<string[]>}
 */
async function destinatariosDoAtendimento(tenantId, responsavelId, autorId, donosCache) {
  if (responsavelId) {
    return responsavelId === autorId ? [] : [responsavelId];
  }

  if (!donosCache.cache) {
    donosCache.cache = await donosAtivosDoTenant(tenantId);
  }

  return donosCache.cache.filter((id) => id && id !== autorId);
}

/**
 * Novo card criado automaticamente no pipeline de atendimento ao ganhar uma venda.
 *
 * @param {string} tenantId
 * @param {{
 *   id: string,
 *   leadId: string,
 *   leadNome?: string | null,
 *   pipelineId: string,
 *   pipelineNome?: string | null,
 *   statusLabel?: string | null,
 *   responsavelId?: string | null,
 * }[]} atendimentos
 * @param {string | null | undefined} autorId
 */
export async function notificarAtendimentosCriados(tenantId, atendimentos, autorId = null) {
  if (!atendimentos?.length) {
    return 0;
  }

  const { MODULO, ROTA, ATENDIMENTO_CRIADO } = NOTIFICACOES_PIPELINE;
  const donosCache = { cache: null };
  const itens = [];

  try {
    for (const atendimento of atendimentos) {
      const destinatarios = await destinatariosDoAtendimento(
        tenantId,
        atendimento.responsavelId,
        autorId,
        donosCache,
      );
      const lead = nomeDoLead(atendimento.leadNome);
      const pipeline = nomeDoPipeline(atendimento.pipelineNome);
      const corpo = atendimento.statusLabel
        ? `"${lead}" entrou em ${pipeline} (${atendimento.statusLabel})`
        : `"${lead}" entrou em ${pipeline}`;

      for (const usuarioId of destinatarios) {
        itens.push({
          usuarioId,
          modulo: MODULO,
          tipo: ATENDIMENTO_CRIADO,
          titulo: 'Novo atendimento aberto',
          corpo,
          dados: {
            rota: ROTA,
            pipelineId: atendimento.pipelineId,
            leadId: atendimento.leadId,
            oportunidadeId: atendimento.id,
          },
          chaveDedup: `${ATENDIMENTO_CRIADO}:${atendimento.id}`,
        });
      }
    }

    if (itens.length === 0) {
      return 0;
    }

    return await criarNotificacoes(tenantId, itens);
  } catch {
    return 0;
  }
}

/**
 * Venda de origem foi reaberta: alerta o responsável do atendimento vinculado.
 *
 * @param {string} tenantId
 * @param {{
 *   id: string,
 *   leadId: string,
 *   leadNome?: string | null,
 *   pipelineId: string,
 *   pipelineNome?: string | null,
 *   responsavelId?: string | null,
 *   reabertaEm?: Date | string | null,
 * }[]} atendimentos
 * @param {string | null | undefined} autorId
 */
export async function notificarOrigemReaberta(tenantId, atendimentos, autorId = null) {
  if (!atendimentos?.length) {
    return 0;
  }

  const { MODULO, ROTA, ORIGEM_REABERTA } = NOTIFICACOES_PIPELINE;
  const donosCache = { cache: null };
  const itens = [];

  try {
    for (const atendimento of atendimentos) {
      const destinatarios = await destinatariosDoAtendimento(
        tenantId,
        atendimento.responsavelId,
        autorId,
        donosCache,
      );
      const lead = nomeDoLead(atendimento.leadNome);
      const pipeline = nomeDoPipeline(atendimento.pipelineNome);
      const versao = carimboDeVersao(atendimento.reabertaEm);

      for (const usuarioId of destinatarios) {
        itens.push({
          usuarioId,
          modulo: MODULO,
          tipo: ORIGEM_REABERTA,
          titulo: 'Venda de origem reaberta',
          corpo: `A venda de "${lead}" foi reaberta; revise o atendimento em ${pipeline}.`,
          dados: {
            rota: ROTA,
            pipelineId: atendimento.pipelineId,
            leadId: atendimento.leadId,
            oportunidadeId: atendimento.id,
          },
          chaveDedup: `${ORIGEM_REABERTA}:${atendimento.id}:${versao}`,
        });
      }
    }

    if (itens.length === 0) {
      return 0;
    }

    return await criarNotificacoes(tenantId, itens);
  } catch {
    return 0;
  }
}

/**
 * Oportunidade ou atendimento atribuído a outro usuário.
 *
 * @param {string} tenantId
 * @param {{
 *   oportunidadeId: string,
 *   leadId: string,
 *   leadNome?: string | null,
 *   pipelineId: string,
 *   pipelineNome?: string | null,
 *   pipelineTipo?: string | null,
 *   responsavelId?: string | null,
 *   atualizadaEm?: Date | string | null,
 * }} dados
 * @param {string | null | undefined} autorId
 */
export async function notificarOportunidadeAtribuida(tenantId, dados, autorId = null) {
  if (!dados.responsavelId || dados.responsavelId === autorId) {
    return 0;
  }

  const { MODULO, ROTA, OPORTUNIDADE_ATRIBUIDA } = NOTIFICACOES_PIPELINE;
  const ehAtendimento = dados.pipelineTipo === TIPOS_PIPELINE.ATENDIMENTO;
  const versao = carimboDeVersao(dados.atualizadaEm);

  try {
    return await criarNotificacoes(tenantId, [
      {
        usuarioId: dados.responsavelId,
        modulo: MODULO,
        tipo: OPORTUNIDADE_ATRIBUIDA,
        titulo: ehAtendimento ? 'Atendimento atribuído a você' : 'Oportunidade atribuída a você',
        corpo: `"${nomeDoLead(dados.leadNome)}" em ${nomeDoPipeline(dados.pipelineNome)}`,
        dados: {
          rota: ROTA,
          pipelineId: dados.pipelineId,
          leadId: dados.leadId,
          oportunidadeId: dados.oportunidadeId,
        },
        chaveDedup: `${OPORTUNIDADE_ATRIBUIDA}:${dados.oportunidadeId}:${dados.responsavelId}:${versao}`,
      },
    ]);
  } catch {
    return 0;
  }
}

/**
 * Card movido para outra etapa do pipeline por outro usuário.
 *
 * @param {string} tenantId
 * @param {{
 *   oportunidadeId: string,
 *   leadId: string,
 *   leadNome?: string | null,
 *   pipelineId: string,
 *   pipelineNome?: string | null,
 *   pipelineTipo?: string | null,
 *   statusKey: string,
 *   statusLabel?: string | null,
 *   responsavelId?: string | null,
 *   atualizadaEm?: Date | string | null,
 * }} dados
 * @param {string | null | undefined} autorId
 */
export async function notificarOportunidadeMovida(tenantId, dados, autorId = null) {
  if (!dados.responsavelId || dados.responsavelId === autorId) {
    return 0;
  }

  const { MODULO, ROTA, OPORTUNIDADE_MOVIDA } = NOTIFICACOES_PIPELINE;
  const ehAtendimento = dados.pipelineTipo === TIPOS_PIPELINE.ATENDIMENTO;
  const versao = carimboDeVersao(dados.atualizadaEm);
  const etapa = dados.statusLabel?.trim() || dados.statusKey;

  try {
    return await criarNotificacoes(tenantId, [
      {
        usuarioId: dados.responsavelId,
        modulo: MODULO,
        tipo: OPORTUNIDADE_MOVIDA,
        titulo: ehAtendimento ? 'Atendimento mudou de etapa' : 'Oportunidade mudou de etapa',
        corpo: `"${nomeDoLead(dados.leadNome)}" foi para "${etapa}" (${nomeDoPipeline(dados.pipelineNome)})`,
        dados: {
          rota: ROTA,
          pipelineId: dados.pipelineId,
          leadId: dados.leadId,
          oportunidadeId: dados.oportunidadeId,
        },
        chaveDedup: `${OPORTUNIDADE_MOVIDA}:${dados.oportunidadeId}:${dados.statusKey}:${versao}`,
      },
    ]);
  } catch {
    return 0;
  }
}

/**
 * Dispara as notificações dos efeitos automáticos de pós-venda coletados durante a transação.
 *
 * @param {string} tenantId
 * @param {{ atendimentosCriados?: any[], atendimentosReabertos?: any[] } | undefined} efeitos
 * @param {string | null | undefined} autorId
 */
export async function notificarEfeitosDoPipeline(tenantId, efeitos, autorId = null) {
  if (!efeitos) {
    return;
  }

  await Promise.all([
    notificarAtendimentosCriados(tenantId, efeitos.atendimentosCriados, autorId),
    notificarOrigemReaberta(tenantId, efeitos.atendimentosReabertos, autorId),
  ]);
}
