/**
 * @file Fluxo de caixa do financeiro (M7.1): realizado + previsto por dia, semana ou mês, no fuso
 * do tenant, com saldo acumulado e filtro por conta.
 */
import { erroDeValidacao } from '#core/errors/app-error.js';

import { listarContas } from '../adapters/cadastros.repository.js';
import { somarAtrasados, somarFluxo } from '../adapters/fluxo.repository.js';
import { AGRUPAMENTOS_DO_FLUXO, LIMITES, MENSAGENS } from '../constants.js';
import { hojeNoTenant } from './contexto.js';

const DIA_MS = 86_400_000;
const DIAS_NA_SEMANA = 7;
const TAMANHO_DO_DIA_ISO = 10;

/** @param {string} dia */
const emUtc = (dia) => new Date(`${dia}T00:00:00Z`);

/** @param {Date} data */
const paraDia = (data) => data.toISOString().slice(0, TAMANHO_DO_DIA_ISO);

/**
 * Início do período que contém o dia (semana começa na segunda, como o `date_trunc` do Postgres).
 *
 * @param {string} dia
 * @param {string} agrupar
 */
function inicioDoPeriodo(dia, agrupar) {
  const data = emUtc(dia);

  if (agrupar === AGRUPAMENTOS_DO_FLUXO.SEMANA) {
    data.setUTCDate(data.getUTCDate() - ((data.getUTCDay() + DIAS_NA_SEMANA - 1) % DIAS_NA_SEMANA));
  } else if (agrupar === AGRUPAMENTOS_DO_FLUXO.MES) {
    data.setUTCDate(1);
  }

  return paraDia(data);
}

/**
 * @param {string} inicio
 * @param {string} agrupar
 */
function proximoPeriodo(inicio, agrupar) {
  const data = emUtc(inicio);

  if (agrupar === AGRUPAMENTOS_DO_FLUXO.MES) {
    data.setUTCMonth(data.getUTCMonth() + 1);
  } else {
    data.setUTCDate(
      data.getUTCDate() + (agrupar === AGRUPAMENTOS_DO_FLUXO.SEMANA ? DIAS_NA_SEMANA : 1),
    );
  }

  return paraDia(data);
}

/** @param {string} dia */
const diaAnterior = (dia) => paraDia(new Date(emUtc(dia).getTime() - DIA_MS));

/**
 * O período padrão é o mês de hoje no fuso do tenant.
 *
 * @param {string} hoje
 */
function mesDe(hoje) {
  const inicio = inicioDoPeriodo(hoje, AGRUPAMENTOS_DO_FLUXO.MES);

  return { de: inicio, ate: diaAnterior(proximoPeriodo(inicio, AGRUPAMENTOS_DO_FLUXO.MES)) };
}

const vazio = () => ({ entradas: 0, saidas: 0 });

/**
 * @param {import('./contexto.js').Contexto} ctx
 * @param {{ de?: string, ate?: string, agrupar: string, contaId?: string }} filtro
 */
export async function obterFluxo(ctx, filtro) {
  const { tenantId } = ctx;
  const hoje = await hojeNoTenant(tenantId);
  const padrao = mesDe(hoje);
  const de = filtro.de ?? padrao.de;
  // Só o início: vai até o fim do mês dele.
  const ate = filtro.ate ?? mesDe(de).ate;
  const contaId = filtro.contaId ?? null;

  if (ate < de) {
    throw erroDeValidacao('ate', MENSAGENS.PERIODO_INVALIDO);
  }

  if ((emUtc(ate).getTime() - emUtc(de).getTime()) / DIA_MS >= LIMITES.MAX_DIAS_DO_FLUXO) {
    throw erroDeValidacao('ate', MENSAGENS.PERIODO_LONGO);
  }

  if (contaId && (await listarContas(tenantId, { id: contaId })).length === 0) {
    throw erroDeValidacao('contaId', MENSAGENS.CONTA_INVALIDA);
  }

  const somas = await somarFluxo(tenantId, { de, ate, agrupar: filtro.agrupar, contaId });
  const periodos = [];
  let saldoRealizado = somas.saldoAntesCentavos;
  let saldoProjetado = somas.saldoAntesCentavos;

  for (
    let chave = inicioDoPeriodo(de, filtro.agrupar);
    chave <= ate;
    chave = proximoPeriodo(chave, filtro.agrupar)
  ) {
    const realizado = somas.realizado.get(chave) ?? vazio();
    const transferencias = somas.transferencias.get(chave) ?? vazio();
    const previsto = somas.previsto.get(chave) ?? vazio();
    const movimento =
      realizado.entradas - realizado.saidas + transferencias.entradas - transferencias.saidas;
    const fim = diaAnterior(proximoPeriodo(chave, filtro.agrupar));

    saldoRealizado += movimento;
    saldoProjetado += movimento + (contaId ? 0 : previsto.entradas - previsto.saidas);

    periodos.push({
      inicio: chave < de ? de : chave,
      fim: fim > ate ? ate : fim,
      realizado: {
        entradasCentavos: realizado.entradas,
        saidasCentavos: realizado.saidas,
        transferenciasEntradaCentavos: transferencias.entradas,
        transferenciasSaidaCentavos: transferencias.saidas,
      },
      // Com filtro de conta, o previsto não se aplica: lançamento em aberto não tem conta.
      previsto: contaId
        ? null
        : { entradasCentavos: previsto.entradas, saidasCentavos: previsto.saidas },
      saldoRealizadoCentavos: saldoRealizado,
      saldoProjetadoCentavos: saldoProjetado,
    });
  }

  return {
    de,
    ate,
    agrupar: filtro.agrupar,
    contaId,
    saldoInicialCentavos: somas.saldoAntesCentavos,
    periodos,
    // Como o previsto, sem sentido com filtro de conta: lançamento em aberto não tem conta.
    atrasados: contaId ? null : await somarAtrasados(tenantId, hoje),
  };
}
