/**
 * @file Prazo de primeira resposta (S3-C04, EQP-05) e reencaminhamento sem resposta (S3-C05,
 * TRA-11). Desligados por padrão. O prazo só corre no horário de atendimento. A tela recebe os
 * instantes "perto" e "estourado" de cada conversa; a varredura do worker avisa pelo sino e, com o
 * reencaminhamento ligado (e o roteamento), devolve à fila e roteia sem o dono anterior.
 * @layer service
 */
import { erroDeConflito, erroDeValidacao } from '#core/errors/app-error.js';
import { criarNotificacoes, donosAtivosDoTenant } from '#core/notificacoes/notificacoes.js';
import { featureAtiva } from '#core/tenant/feature-flags.js';
import { listarTenantsAtivosDoModulo } from '#core/tenant/module-access.js';
import { haHumanoDisponivel } from '#modules/nucleo/atendimento/conhecimento/horario.js';
import { ATENDIMENTO_FEATURES, MODULO_ATENDIMENTO } from '#modules/nucleo/atendimento/constants.js';
import { TIPOS_DE_AVISO } from '#modules/nucleo/atendimento/inbox/tempo-real.publico.js';
import {
  ORIGENS_DO_ROTEAMENTO,
  roteamentoLigado,
  rotearSemFalhar,
} from '#modules/nucleo/atendimento/roteamento/roteamento.publico.js';
import { avisarSemFalhar } from '#modules/nucleo/atendimento/services/avisar-conversa.service.js';

import { devolverAFila, gravarConfigDoSla, listarEsperas } from '../adapters/sla.repository.js';
import {
  MENSAGENS_DO_SLA,
  NOTA_DO_REENCAMINHAMENTO,
  NOTIFICACOES_DO_SLA,
  VARREDURA_DO_SLA,
} from '../constants.js';
import { contaNoPrazo, deveReencaminhar, prazosDaEspera } from '../regras.js';
import { configDoTenant, horarioDoTenant } from './selo.service.js';

const PREFIXO_DO_LOG = '[atendimento]';
const MS_POR_DIA = 86_400_000;

/** @typedef {{ tenantId: string, userId: string, role: string }} Leitor */

/** @param {Leitor} leitor */
export async function obterSla(leitor) {
  const [config, roteamentoAtivo] = await Promise.all([
    configDoTenant(leitor.tenantId),
    roteamentoLigado(leitor.tenantId),
  ]);

  return {
    prazoMinutos: config.prazoMinutos,
    reencaminhar: config.reencaminhar,
    maxReencaminhamentos: config.maxReencaminhamentos,
    roteamentoAtivo,
  };
}

/**
 * @param {Leitor} leitor
 * @param {{ prazoMinutos: number | null, reencaminhar: boolean, maxReencaminhamentos: number }} entrada
 */
export async function definirSla(leitor, entrada) {
  if (entrada.reencaminhar) {
    if (!entrada.prazoMinutos) {
      throw erroDeValidacao('prazoMinutos', MENSAGENS_DO_SLA.SEM_PRAZO);
    }

    if (!(await roteamentoLigado(leitor.tenantId))) {
      throw erroDeConflito('reencaminhar', MENSAGENS_DO_SLA.SEM_ROTEAMENTO);
    }
  }

  await gravarConfigDoSla(leitor.tenantId, { ...entrada, usuarioId: leitor.userId });

  return obterSla(leitor);
}

/**
 * @param {typeof NOTIFICACOES_DO_SLA.PERTO} aviso
 * @param {string[]} usuarioIds
 * @param {import('../regras.js').Espera} espera
 */
const notificacoes = (aviso, usuarioIds, { conversaId, desde }) =>
  [...new Set(usuarioIds)].map((usuarioId) => ({
    usuarioId,
    modulo: MODULO_ATENDIMENTO,
    tipo: aviso.TIPO,
    titulo: aviso.TITULO,
    corpo: aviso.CORPO,
    dados: { conversaId },
    // Uma vez por pessoa em cada espera; a varredura repete sem duplicar.
    chaveDedup: `${aviso.TIPO}:${conversaId}:${desde.getTime()}`,
  }));

/**
 * O sino da espera: perto, para o dono da conversa (sem dono, os DONOs); estourado, para os dois.
 *
 * @param {import('../regras.js').Espera} espera
 * @param {{ pertoEm: Date | null, prazoEm: Date | null }} prazos
 * @param {string[]} donos
 * @param {Date} agora
 */
function avisosDaEspera(espera, { pertoEm, prazoEm }, donos, agora) {
  const { responsavelId } = espera;

  if (prazoEm && prazoEm <= agora) {
    return notificacoes(
      NOTIFICACOES_DO_SLA.ESTOURADO,
      [...donos, ...(responsavelId ? [responsavelId] : [])],
      espera,
    );
  }

  if (pertoEm && pertoEm <= agora) {
    return notificacoes(NOTIFICACOES_DO_SLA.PERTO, responsavelId ? [responsavelId] : donos, espera);
  }

  return [];
}

/**
 * Devolve à fila e roteia sem quem já deixou a espera passar.
 *
 * @param {string} tenantId
 * @param {import('../regras.js').Espera} espera
 * @param {number} maximo
 * @param {Date} agora
 */
async function reencaminhar(tenantId, espera, maximo, agora) {
  const { conversaId, responsavelId } = espera;
  const devolvida = await devolverAFila(tenantId, {
    espera,
    maximo,
    nota: NOTA_DO_REENCAMINHAMENTO,
  });

  if (!devolvida) {
    return false;
  }

  await avisarSemFalhar(tenantId, conversaId, TIPOS_DE_AVISO.ATRIBUICAO, {
    responsavelAnteriorId: /** @type {string} */ (responsavelId),
  });

  await rotearSemFalhar({
    tenantId,
    conversaId,
    origem: ORIGENS_DO_ROTEAMENTO.REENCAMINHAMENTO,
    excluir: [...espera.anteriores, /** @type {string} */ (responsavelId)],
    agora,
  });

  await criarNotificacoes(tenantId, [
    {
      ...notificacoes(
        NOTIFICACOES_DO_SLA.REENCAMINHADA,
        [/** @type {string} */ (responsavelId)],
        espera,
      )[0],
      chaveDedup: `${NOTIFICACOES_DO_SLA.REENCAMINHADA.TIPO}:${conversaId}:${agora.getTime()}`,
    },
  ]);

  return true;
}

/**
 * @param {string} tenantId
 * @param {Date} agora
 */
export async function varrerSlaDoTenant(tenantId, agora) {
  const total = { avisos: 0, reencaminhadas: 0, falhas: 0 };
  const config = await configDoTenant(tenantId);

  if (!config.prazoMinutos || !(await featureAtiva(tenantId, ATENDIMENTO_FEATURES.INBOX))) {
    return total;
  }

  const esperas = (
    await listarEsperas(tenantId, {
      desde: new Date(agora.getTime() - VARREDURA_DO_SLA.JANELA_DIAS * MS_POR_DIA),
      limite: VARREDURA_DO_SLA.LOTE,
    })
  ).filter((espera) => contaNoPrazo(espera, config));

  if (esperas.length === 0) {
    return total;
  }

  const [horario, donos, roteia] = await Promise.all([
    horarioDoTenant(tenantId, agora),
    donosAtivosDoTenant(tenantId),
    config.reencaminhar ? roteamentoLigado(tenantId) : false,
  ]);
  // Fora do horário ninguém é reencaminhado: não haveria quem recebesse.
  const podeReencaminhar = roteia && haHumanoDisponivel(horario, agora).disponivel;

  for (const espera of esperas) {
    try {
      const prazos = prazosDaEspera(horario, espera.desde, config.prazoMinutos);

      total.avisos += await criarNotificacoes(
        tenantId,
        avisosDaEspera(espera, prazos, donos, agora),
      );

      if (
        podeReencaminhar &&
        deveReencaminhar(espera, config, horario, agora) &&
        (await reencaminhar(tenantId, espera, config.maxReencaminhamentos, agora))
      ) {
        total.reencaminhadas += 1;
      }
    } catch {
      total.falhas += 1;

      console.warn(
        `${PREFIXO_DO_LOG} prazo de resposta: conversa ${espera.conversaId} (tenant ${tenantId}) falhou`,
      );
    }
  }

  return total;
}

/**
 * Uma rodada em todos os tenants com o módulo ativo. Um tenant que falha não para os outros.
 *
 * @param {{ agora?: Date }} [opcoes]
 */
export async function varrerSla({ agora = new Date() } = {}) {
  const total = { avisos: 0, reencaminhadas: 0, falhas: 0 };

  for (const { tenantId } of await listarTenantsAtivosDoModulo(MODULO_ATENDIMENTO)) {
    try {
      const doTenant = await varrerSlaDoTenant(tenantId, agora);

      total.avisos += doTenant.avisos;
      total.reencaminhadas += doTenant.reencaminhadas;
      total.falhas += doTenant.falhas;
    } catch {
      total.falhas += 1;
      console.warn(`${PREFIXO_DO_LOG} prazo de resposta: tenant ${tenantId} falhou`);
    }
  }

  return total;
}
