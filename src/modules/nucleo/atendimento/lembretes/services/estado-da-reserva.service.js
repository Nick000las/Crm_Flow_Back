/**
 * @file O estado dos lembretes de cada reserva para a tela da equipe (ficha e agenda): confirmação,
 * lembrete (e a resposta do cliente) e a anamnese (pendente, enviada ou preenchida). Só leitura.
 */
import { obterApiPublica } from '#core/registry/modules.js';
import { DEPENDENCIAS_DO_CRM } from '#modules/nucleo/atendimento/constants.js';

import { listarEstadoPorReservas } from '../adapters/lembretes.repository.js';
import { DEPENDENCIAS_DA_AGENDA, TIPOS_DE_LEMBRETE as T } from '../constants.js';
import { anamneseDaReserva, situacaoDaAnamnese } from '../regras.js';
import { carregarConfiguracao } from './configuracao.service.js';

/** @param {import('../adapters/lembretes.repository.js').LinhaDoLembrete | undefined} linha */
function resumo(linha) {
  return linha
    ? {
        estado: linha.estado,
        motivo: linha.motivo,
        forma: linha.forma,
        enviadoEm: linha.enviado_em ? new Date(linha.enviado_em).toISOString() : null,
        resposta: linha.resposta,
        respondidoEm: linha.respondido_em ? new Date(linha.respondido_em).toISOString() : null,
      }
    : null;
}

/**
 * Situação do link da anamnese no CRM (preenchida?). Sem CRM, `false`.
 *
 * @param {string} tenantId
 * @param {string[]} linkIds
 * @returns {Promise<Set<string>>}  os links já preenchidos
 */
async function linksPreenchidos(tenantId, linkIds) {
  if (linkIds.length === 0) {
    return new Set();
  }

  try {
    const api = /** @type {any} */ (obterApiPublica(DEPENDENCIAS_DO_CRM.MODULO));
    const situacoes = await api.lerSituacaoDosLinksFormulario(tenantId, linkIds);

    return new Set(situacoes.filter((s) => s.respondidoEm).map((s) => s.id));
  } catch {
    return new Set();
  }
}

/**
 * @param {string} tenantId
 * @param {string[]} reservaIds
 */
export async function estadoDosLembretesPorReserva(tenantId, reservaIds) {
  const [linhas, dados, { itens }] = await Promise.all([
    listarEstadoPorReservas(tenantId, reservaIds),
    carregarConfiguracao(tenantId),
    /** @type {any} */ (obterApiPublica(DEPENDENCIAS_DA_AGENDA.MODULO)).reservasPorId(tenantId, {
      ids: reservaIds,
    }),
  ]);
  const preenchidos = await linksPreenchidos(
    tenantId,
    linhas
      .filter((l) => l.tipo === T.ANAMNESE && l.link_id)
      .map((l) => /** @type {string} */ (l.link_id)),
  );

  return itens.map((reserva) => {
    const dela = linhas.filter((l) => l.reserva_id === reserva.id);
    const doTipo = (tipo) => dela.find((l) => l.tipo === tipo);
    const anamnese = doTipo(T.ANAMNESE);
    const configurada = Boolean(
      anamneseDaReserva(dados.configuracao, dados.servicos, reserva.servicoId),
    );

    return {
      reservaId: reserva.id,
      confirmacao: resumo(doTipo(T.CONFIRMACAO)),
      lembrete: resumo(doTipo(T.LEMBRETE)),
      lembreteDuasHoras: resumo(doTipo(T.LEMBRETE_2H)),
      confirmadaPeloClienteEm: reserva.confirmadaPeloClienteEm,
      anamnese: {
        situacao: situacaoDaAnamnese({
          configurada: configurada || Boolean(anamnese),
          enviadoEm: anamnese?.estado === 'enviado' ? anamnese.enviado_em : null,
          preenchida: Boolean(anamnese?.link_id && preenchidos.has(anamnese.link_id)),
        }),
        motivo: anamnese?.estado === 'nao_enviado' ? anamnese.motivo : null,
      },
    };
  });
}
