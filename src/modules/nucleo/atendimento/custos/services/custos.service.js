/**
 * @file Custo mensal do atendimento (S2-H03): IA e mensagens de template da Meta, mês a mês.
 */
import { lerConfiguracao } from '#core/configuracao-tenant/configuracao-tenant.service.js';
import { erroNaoEncontrado } from '#core/errors/app-error.js';
import { buscarFusoDoTenant } from '#modules/nucleo/atendimento/adapters/uso-ia.repository.js';
import {
  custoComoNumero,
  mesDoInstante,
} from '#modules/nucleo/atendimento/services/uso-ia.calculo.js';

import { contarEnviosDeTemplate, usoDeIAPorMes } from '../adapters/custos.repository.js';
import { custoDaMeta, somarCentavos, totalDoMes, ultimosMeses } from '../calculo.js';
import { valoresDaMetaDoValor } from '../configuracao.js';
import {
  CHAVE_DOS_CUSTOS_DA_META,
  LIMITES_DOS_CUSTOS,
  LISTA_DE_CATEGORIAS_DA_META,
  MENSAGENS_DOS_CUSTOS,
  MOEDA_DOS_CUSTOS,
} from '../constants.js';

/**
 * SERVICE: a lista dos últimos meses com o uso de IA (total e por modelo), o envio de templates
 * contado por categoria e, só quando o dono informou o valor por mensagem, o custo estimado da
 * Meta. Nunca há preço padrão da Meta: sem valor informado, só a contagem.
 *
 * @param {string} tenantId
 * @param {{ meses?: number, agora?: Date }} [opcoes]
 */
export async function obterCustosMensais(tenantId, { meses, agora = new Date() } = {}) {
  const fuso = await buscarFusoDoTenant(tenantId);

  if (!fuso) {
    throw erroNaoEncontrado('Empresa não encontrada.');
  }

  const quantidade = meses ?? LIMITES_DOS_CUSTOS.MESES_PADRAO;
  const lista = ultimosMeses(mesDoInstante(agora, fuso), quantidade);
  const desde = lista[lista.length - 1];
  const [envios, usos, configuracao] = await Promise.all([
    contarEnviosDeTemplate(tenantId, desde, fuso),
    usoDeIAPorMes(tenantId, desde, fuso),
    lerConfiguracao(tenantId, CHAVE_DOS_CUSTOS_DA_META),
  ]);
  const { valoresPorMensagem } = valoresDaMetaDoValor(configuracao);
  const valorInformado = LISTA_DE_CATEGORIAS_DA_META.some((c) => valoresPorMensagem[c] !== null);

  return {
    moeda: MOEDA_DOS_CUSTOS,
    valoresPorMensagem,
    valorInformado,
    aviso: valorInformado ? MENSAGENS_DOS_CUSTOS.AVISO_DO_VALOR_INFORMADO : null,
    meses: lista.map((mes) => montarMes(mes, { envios, usos, valoresPorMensagem })),
  };
}

/**
 * @param {string} mes
 * @param {{
 *   envios: { mes: string, categoria: string | null, quantidade: number }[],
 *   usos: { mes: string, modelo: string, unidade: string, quantidade: number, chamadas: number,
 *     total: string }[],
 *   valoresPorMensagem: Record<string, number | null>,
 * }} dados
 */
function montarMes(mes, { envios, usos, valoresPorMensagem }) {
  /** @type {Record<string, number>} */
  const contagem = Object.fromEntries(LISTA_DE_CATEGORIAS_DA_META.map((c) => [c, 0]));
  let semCategoria = 0;

  for (const { mes: mesDoEnvio, categoria, quantidade } of envios) {
    if (mesDoEnvio !== mes) {
      continue;
    }

    if (categoria && categoria in contagem) {
      contagem[categoria] += quantidade;
    } else {
      semCategoria += quantidade;
    }
  }

  const porModelo = usos
    .filter((uso) => uso.mes === mes)
    .map((uso) => ({
      modelo: uso.modelo,
      unidade: uso.unidade,
      quantidade: uso.quantidade,
      chamadas: uso.chamadas,
      totalCentavos: custoComoNumero(uso.total),
    }));
  const iaCentavos = somarCentavos(porModelo.map(({ totalCentavos }) => totalCentavos));
  const meta = custoDaMeta(contagem, valoresPorMensagem);
  const { totalCentavos, parcial } = totalDoMes(iaCentavos, meta);

  return {
    mes,
    ia: { totalCentavos: iaCentavos, porModelo },
    meta: {
      mensagens: {
        ...contagem,
        semCategoria,
        total: Object.values(contagem).reduce((a, b) => a + b, semCategoria),
      },
      porCategoria: meta.porCategoria,
      custoCentavos: meta.custoCentavos,
      completo: meta.completo,
    },
    totalCentavos,
    totalParcial: parcial,
  };
}
