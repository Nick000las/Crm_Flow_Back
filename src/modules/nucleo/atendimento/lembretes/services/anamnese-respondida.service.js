/**
 * @file Aviso ao profissional quando o cliente preenche a anamnese (S3-A06, AG-08). Lê o
 * `form.submitted` do CRM por cursor próprio e, se o formulário é a anamnese de uma reserva
 * confirmada da pessoa, avisa no sino o usuário ligado ao profissional; sem vínculo, os donos. Uma
 * notificação por resposta (a chave de dedup é o id dela). O aviso não leva nome, resposta nem
 * dado de saúde.
 * @layer service
 */
import { consumidorRegistrado, registrarConsumidor } from '#core/eventos/eventos.js';
import { criarNotificacoes, donosAtivosDoTenant } from '#core/notificacoes/notificacoes.js';
import { obterApiPublica } from '#core/registry/modules.js';
import { featureAtiva } from '#core/tenant/feature-flags.js';
import { moduloAtivo } from '#core/tenant/module-access.js';
import { MODULO_ATENDIMENTO } from '#modules/nucleo/atendimento/constants.js';
import { PAPEIS_QUE_RECEBEM_CONVERSA } from '#modules/nucleo/atendimento/inbox/atribuicao.constants.js';
import { buscarColegasAtivos } from '#modules/nucleo/atendimento/notas-internas/adapters/notas-internas.repository.js';

import {
  CONSUMIDOR_DA_ANAMNESE_RESPONDIDA,
  DEPENDENCIAS_DA_AGENDA,
  TIPO_DE_NOTIFICACAO_DA_ANAMNESE,
} from '../constants.js';
import { anamneseDaReserva, dataParaOCliente } from '../regras.js';
import { carregarConfiguracao } from './configuracao.service.js';

/** @returns {Record<string, (...args: any[]) => Promise<any>>} */
const apiDaAgenda = () => /** @type {any} */ (obterApiPublica(DEPENDENCIAS_DA_AGENDA.MODULO));

/** @param {string} tenantId */
async function tenantAtivo(tenantId) {
  const ativos = await Promise.all([
    moduloAtivo(tenantId, MODULO_ATENDIMENTO),
    moduloAtivo(tenantId, DEPENDENCIAS_DA_AGENDA.MODULO),
    featureAtiva(tenantId, DEPENDENCIAS_DA_AGENDA.FEATURE),
  ]);

  return ativos.every(Boolean);
}

/**
 * @param {string} tenantId
 * @param {string | null} usuarioId  o usuário do profissional da reserva
 */
async function destinatarios(tenantId, usuarioId) {
  const [profissional] = await buscarColegasAtivos(
    tenantId,
    usuarioId ? [usuarioId] : [],
    PAPEIS_QUE_RECEBEM_CONVERSA,
  );

  return profissional ? [profissional.id] : donosAtivosDoTenant(tenantId);
}

/**
 * Erro sobe: o consumidor do C1 tenta o evento de novo.
 *
 * @param {import('#core/types/module.js').EventoCRM} evento
 * @param {{ tenantId: string, agora?: Date }} ctx
 */
export async function tratarAnamneseRespondida(evento, { tenantId, agora = new Date() }) {
  const { formularioId, leadId } = evento.chaves ?? {};

  if (!formularioId || !leadId || !(await tenantAtivo(tenantId))) {
    return;
  }

  const { configuracao, servicos } = await carregarConfiguracao(tenantId);
  const ehAnamnese = [configuracao.anamnesePadrao, ...servicos].some(
    (item) => item?.formularioId === formularioId,
  );

  if (!ehAnamnese) {
    return;
  }

  const { itens } = await apiDaAgenda().reservasDaPessoaParaLembrar(tenantId, {
    pessoaId: leadId,
    de: agora,
  });
  const reserva = itens.find(
    (item) =>
      anamneseDaReserva(configuracao, servicos, item.servicoId)?.formularioId === formularioId,
  );

  if (!reserva) {
    return;
  }

  const servico = reserva.servicoNome ? ` de ${reserva.servicoNome}` : '';
  const quando = `${dataParaOCliente(reserva.data)} às ${reserva.hora}`;
  const usuarios = await destinatarios(tenantId, reserva.profissionalUsuarioId);

  await criarNotificacoes(
    tenantId,
    usuarios.map((usuarioId) => ({
      usuarioId,
      modulo: MODULO_ATENDIMENTO,
      tipo: TIPO_DE_NOTIFICACAO_DA_ANAMNESE,
      titulo: 'Anamnese preenchida',
      corpo: `O cliente do agendamento${servico} em ${quando} (${reserva.recursoNome}) preencheu a anamnese.`,
      dados: { reservaId: reserva.id, pessoaId: leadId, rota: `/agenda?data=${reserva.data}` },
      chaveDedup: `${TIPO_DE_NOTIFICACAO_DA_ANAMNESE}:${evento.entidade.id}`,
    })),
  );
}

/** Registra o consumidor no processo, uma vez só. Novo começa do "agora" (C1). */
export function registrarConsumidorDaAnamnese() {
  if (consumidorRegistrado(CONSUMIDOR_DA_ANAMNESE_RESPONDIDA.NOME)) {
    return;
  }

  registrarConsumidor({
    nome: CONSUMIDOR_DA_ANAMNESE_RESPONDIDA.NOME,
    fonte: CONSUMIDOR_DA_ANAMNESE_RESPONDIDA.FONTE,
    tipos: [...CONSUMIDOR_DA_ANAMNESE_RESPONDIDA.TIPOS],
    handler: tratarAnamneseRespondida,
  });
}
