/**
 * @file Consulta da auditoria das respostas do bot por conversa (S1-D09, SEG-05): o que o bot
 * respondeu, com base em quê e quem aprovou. Só leitura; não registra texto em log.
 * @layer service
 */
import { erroNaoEncontrado } from '#core/errors/app-error.js';
import { lerDonoDaConversa } from '#modules/nucleo/atendimento/bot/adapters/rascunhos.repository.js';
import { ENTREGAS_DA_RODADA } from '#modules/nucleo/atendimento/bot/constants.js';
import { MOTIVO_ENVIADO_PELO_PRAZO } from '#modules/nucleo/atendimento/bot/prazo/constants.js';
import { ESTADOS_DO_RASCUNHO } from '#modules/nucleo/atendimento/bot/rascunhos.constants.js';
import { podeVerConversa } from '#modules/nucleo/atendimento/inbox/visibilidade.js';

import { listarRodadasAuditadas } from '../adapters/auditoria.repository.js';
import { SITUACOES_DA_APROVACAO } from '../constants.js';

/**
 * @typedef {import('../adapters/auditoria.repository.js').LinhaDaAuditoria} LinhaDaAuditoria
 * @typedef {{ tenantId: string, userId: string, role: string }} Leitor
 */

const SITUACAO_DO_ESTADO = Object.freeze({
  [ESTADOS_DO_RASCUNHO.PENDENTE]: SITUACOES_DA_APROVACAO.AGUARDANDO,
  [ESTADOS_DO_RASCUNHO.VENCIDO]: SITUACOES_DA_APROVACAO.VENCIDA,
  [ESTADOS_DO_RASCUNHO.ENVIANDO]: SITUACOES_DA_APROVACAO.EM_ENVIO,
  [ESTADOS_DO_RASCUNHO.APROVADO]: SITUACOES_DA_APROVACAO.APROVADA,
  [ESTADOS_DO_RASCUNHO.EDITADO]: SITUACOES_DA_APROVACAO.EDITADA,
  [ESTADOS_DO_RASCUNHO.ASSUMIDO]: SITUACOES_DA_APROVACAO.ASSUMIDA,
  [ESTADOS_DO_RASCUNHO.OBSOLETO]: SITUACOES_DA_APROVACAO.OBSOLETA,
});

/** @param {Date | string | null | undefined} data */
const iso = (data) => (data ? new Date(data).toISOString() : null);

/** @param {LinhaDaAuditoria} linha */
function situacaoDaAprovacao(linha) {
  if (linha.rascunhoEstado) {
    return linha.rascunhoEstado === ESTADOS_DO_RASCUNHO.APROVADO &&
      linha.rascunhoMotivo === MOTIVO_ENVIADO_PELO_PRAZO
      ? SITUACOES_DA_APROVACAO.ENVIADA_PELO_PRAZO
      : SITUACAO_DO_ESTADO[linha.rascunhoEstado];
  }

  if (linha.entrega === ENTREGAS_DA_RODADA.ENVIO) {
    return SITUACOES_DA_APROVACAO.AUTOMATICA;
  }

  return linha.entrega === ENTREGAS_DA_RODADA.RASCUNHO
    ? SITUACOES_DA_APROVACAO.SEM_RASCUNHO
    : SITUACOES_DA_APROVACAO.NAO_SE_APLICA;
}

/**
 * O item da consulta. `textoEnviado` só existe quando há mensagem de saída; depois da
 * anonimização do titular os textos vêm `null` e o resto fica. Função pura.
 *
 * @param {LinhaDaAuditoria} linha
 */
export function itemDaAuditoria(linha) {
  const enviada = Boolean(linha.respostaMensagemId);

  return {
    rodadaId: linha.rodadaId,
    criadaEm: iso(linha.criadaEm),
    mensagemRecebidaId: linha.mensagemRecebidaId,
    estado: linha.estado,
    modoIa: linha.modoIa,
    decisao: linha.decisao,
    motivo: linha.motivo,
    entrega: linha.entrega,
    resposta: {
      textoDoBot: linha.resposta,
      textoEnviado: enviada ? (linha.textoEditado ?? linha.resposta) : null,
      mensagemId: linha.respostaMensagemId,
    },
    base: {
      contextoVersao: linha.contextoVersao,
      modelo: linha.modelo,
      custoCentavos: linha.custoCentavos,
      fontes: linha.fontes ?? null,
    },
    aprovacao: {
      situacao: situacaoDaAprovacao(linha),
      rascunhoId: linha.rascunhoId,
      por: linha.decididoPorId
        ? { id: linha.decididoPorId, nome: linha.decididoPorNome ?? null }
        : null,
      em: iso(linha.decididoEm),
      prazoVencidoEm: iso(linha.prazoVencidoEm),
      clienteAvisadoEm: iso(linha.clienteAvisadoEm),
    },
  };
}

/**
 * GET: as rodadas decididas da conversa, da mais nova para a mais antiga. Conversa que o leitor
 * não vê (ou de outro tenant): 404.
 *
 * @param {Leitor} leitor
 * @param {string} conversaId
 * @param {{ limite: number, cursor?: string | null }} pagina
 */
export async function consultarAuditoriaDaConversa(leitor, conversaId, { limite, cursor = null }) {
  const conversa = await lerDonoDaConversa(leitor.tenantId, conversaId);

  if (!conversa || !podeVerConversa({ usuarioId: leitor.userId, papel: leitor.role }, conversa)) {
    throw erroNaoEncontrado('Conversa não encontrada');
  }

  const linhas = await listarRodadasAuditadas(leitor.tenantId, {
    conversaId,
    limite: limite + 1,
    cursor,
  });
  const pagina = linhas.slice(0, limite);

  return {
    itens: pagina.map(itemDaAuditoria),
    proximoCursor: linhas.length > limite ? pagina[pagina.length - 1].rodadaId : null,
  };
}
