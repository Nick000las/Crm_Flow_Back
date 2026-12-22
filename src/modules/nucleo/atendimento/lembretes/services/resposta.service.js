/**
 * @file A resposta do cliente aos botões do lembrete (S2-B06). O clique volta pelo webhook como
 * texto igual ao rótulo (S2-A12) e, junto, o id do botão (`lemb:<lembreteId>:<acao>`), que é o que
 * este serviço lê:
 *
 * - "Confirmo": carimba a reserva como confirmada pelo cliente (C14 `confirmarPeloCliente`: não muda
 *   a etapa do negócio nem o estado do bot, decisão 7), registra a resposta e agradece. Essa
 *   mensagem já tem a resposta, então o bot não responde de novo.
 * - "Quero remarcar": registra o pedido; a conversa segue para o BOT, que recebe o contexto da
 *   reserva (o bloco da agenda do cliente) e oferece novos horários pelas ferramentas do S2-B05
 *   ou, fora do piloto, vira sugestão. A equipe vê o pedido na reserva.
 *
 * O id só vale se o lembrete é desta conversa (o cliente não age em lembrete de outro).
 */
import { AppError } from '#core/errors/app-error.js';
import { obterApiPublica } from '#core/registry/modules.js';
import { TIPOS_DE_ENVIO } from '#modules/nucleo/atendimento/constants.js';
import { buscarConversaParaEnvio } from '#modules/nucleo/atendimento/envio/adapters/envio.repository.js';

import { buscarLembrete, registrarResposta } from '../adapters/lembretes.repository.js';
import {
  DEPENDENCIAS_DA_AGENDA,
  ESTADOS_DO_LEMBRETE,
  PREFIXO_DO_LOG,
  RESPOSTAS_DO_LEMBRETE,
  TEXTO_DA_PRESENCA_CONFIRMADA,
  TIPOS_DE_LEMBRETE,
} from '../constants.js';
import { provedorPadrao } from '../provedor.js';
import { lerIdDoBotao } from '../regras.js';

/** @returns {Record<string, (...args: any[]) => Promise<any>>} */
const apiDaAgenda = () => /** @type {any} */ (obterApiPublica(DEPENDENCIAS_DA_AGENDA.MODULO));

/** @param {unknown} erro */
const codigoDoErro = (erro) =>
  erro instanceof AppError ? `${erro.code}/${erro.details?.motivo ?? ''}` : 'erro_inesperado';

/**
 * @param {string} tenantId
 * @param {{
 *   conversaId: string,
 *   respostaId: unknown,
 *   agora?: Date,
 *   provedor?: import('../provedor.js').ProvedorDeLembretes,
 * }} pedido
 * @returns {Promise<{ tratada: boolean, acao?: 'confirmar' | 'remarcar', pedirRespostaDoBot: boolean }>}
 */
export async function tratarRespostaDoLembrete(tenantId, pedido) {
  const agora = pedido.agora ?? new Date();
  const provedor = pedido.provedor ?? provedorPadrao;
  const botao = lerIdDoBotao(pedido.respostaId);
  const semTratamento = { tratada: false, pedirRespostaDoBot: true };

  if (!botao) {
    return semTratamento;
  }

  const linha = await buscarLembrete(tenantId, botao.lembreteId);

  if (
    !linha ||
    ![TIPOS_DE_LEMBRETE.LEMBRETE, TIPOS_DE_LEMBRETE.LEMBRETE_2H].includes(linha.tipo) ||
    linha.estado !== ESTADOS_DO_LEMBRETE.ENVIADO ||
    linha.conversa_id !== pedido.conversaId
  ) {
    return semTratamento;
  }

  const [conversa, { itens }] = await Promise.all([
    buscarConversaParaEnvio(tenantId, pedido.conversaId),
    apiDaAgenda().reservasPorId(tenantId, { ids: [linha.reserva_id] }),
  ]);
  const reserva = itens[0];
  const valida =
    Boolean(reserva) &&
    reserva.estado === 'confirmada' &&
    reserva.pessoaId === conversa?.pessoaId &&
    new Date(reserva.inicio).getTime() === new Date(linha.inicio_da_reserva).getTime();

  // Lembrete velho (reserva cancelada ou remarcada depois): o clique segue como texto para o bot.
  if (!valida) {
    return { tratada: true, acao: botao.acao, pedirRespostaDoBot: true };
  }

  if (botao.acao === 'remarcar') {
    await registrarResposta(tenantId, linha.id, RESPOSTAS_DO_LEMBRETE.QUER_REMARCAR, agora);

    return { tratada: true, acao: 'remarcar', pedirRespostaDoBot: true };
  }

  try {
    await apiDaAgenda().confirmarPeloCliente(
      tenantId,
      { reservaId: reserva.id, pessoaId: reserva.pessoaId },
      { agora },
    );
  } catch (erro) {
    // Reserva que mudou no meio: o clique segue como texto para o bot.
    console.warn(
      `${PREFIXO_DO_LOG} presença não confirmada (tenant ${tenantId}): ${codigoDoErro(erro)}`,
    );

    return { tratada: true, acao: 'confirmar', pedirRespostaDoBot: true };
  }

  await registrarResposta(tenantId, linha.id, RESPOSTAS_DO_LEMBRETE.CONFIRMOU, agora);

  try {
    await provedor.enviar({
      tenantId,
      conversaId: pedido.conversaId,
      mensagem: { tipo: 'texto', texto: TEXTO_DA_PRESENCA_CONFIRMADA },
      tipoEnvio: TIPOS_DE_ENVIO.AUTOMACAO,
      usuarioId: null,
    });
  } catch (erro) {
    console.warn(
      `${PREFIXO_DO_LOG} agradecimento não enviado (tenant ${tenantId}): ${codigoDoErro(erro)}`,
    );
  }

  return { tratada: true, acao: 'confirmar', pedirRespostaDoBot: false };
}
