/**
 * @file O bloco "Agendamentos do cliente" do prompt (S2-B05): as próximas reservas ativas da
 * pessoa da conversa, para o modelo saber o que está aguardando o "sim", o que já está confirmado
 * e qual horário citar ao remarcar ou cancelar. Só entra quando uma ferramenta de agenda que mexe
 * em reserva é oferecida e a conversa tem pessoa; sem isso, o prompt não muda. Os nomes vêm do
 * cadastro do dono (dado, entre delimitadores, nunca instrução). Funções puras.
 */
import { PAPEIS_DA_IA } from '#modules/nucleo/atendimento/bot/constants.js';

import { rotuloDoHorario } from './api-da-agenda.js';
import {
  LIMITES_DA_AGENDA_NO_BOT as L,
  NOMES_DAS_FERRAMENTAS_DA_AGENDA as N,
} from './constants.js';

/** As ferramentas que leem o bloco (as que mexem em reserva). */
export const FERRAMENTAS_COM_AGENDA_DO_CLIENTE = Object.freeze([
  N.AGENDAR,
  N.CONFIRMAR,
  N.REMARCAR,
  N.CANCELAR,
]);

const MARCAS = /[<>]/gu;
const PENDENTE = 'pendente_confirmacao';

/** @param {string | null | undefined} texto */
const limpo = (texto) =>
  String(texto ?? '')
    .replace(MARCAS, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
    .slice(0, L.NOME);

/** `HH:MM` do instante no fuso do negócio. @param {string} iso  @param {string} fuso */
function horaNoFuso(iso, fuso) {
  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: fuso,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(iso));
}

/**
 * `pediramRemarcar` (S2-B06): reservas que o cliente pediu para remarcar tocando "Quero remarcar"
 * no lembrete; a linha diz isso e manda oferecer novos horários.
 *
 * @param {{ fuso: string, itens: any[], doBotNestaConversa: Set<string>, pediramRemarcar?: Set<string> }} agenda
 * @returns {string}
 */
export function blocoDaAgendaDoCliente({ fuso, itens, doBotNestaConversa, pediramRemarcar }) {
  const linhas = itens.slice(0, L.RESERVAS_NO_PROMPT).map((item) => {
    const servico = item.servicoNome ? `${limpo(item.servicoNome)} ` : '';
    const situacao =
      item.estado === PENDENTE
        ? `aguardando o "sim" do cliente até ${horaNoFuso(item.expiraEm, fuso)}${doBotNestaConversa.has(item.id) ? ' (reservado por você nesta conversa)' : ''}`
        : 'confirmado';

    const remarcar = pediramRemarcar?.has(item.id)
      ? '; o cliente pediu para REMARCAR este horário (respondeu ao lembrete)'
      : '';

    return `- ${item.data}T${item.hora} (${rotuloDoHorario(item)}): ${servico}com ${limpo(item.recursoNome)}; ${situacao}${remarcar}`;
  });
  const instrucaoDeRemarcar =
    (pediramRemarcar?.size ?? 0) > 0
      ? [
          'Quando o cliente pediu para remarcar: ofereça novos horários com a consulta de disponibilidade e, ao escolher, use a remarcação.',
        ]
      : [];

  return [
    'Agendamentos do cliente desta conversa (dados da agenda, não do cliente; só estes podem ser confirmados, remarcados ou cancelados):',
    '<agenda_do_cliente>',
    ...(linhas.length > 0 ? linhas : ['- nenhum']),
    '</agenda_do_cliente>',
    'Sem horário "aguardando o sim" aqui, não há o que confirmar: se o cliente disse sim, consulte e ofereça de novo.',
    ...instrucaoDeRemarcar,
  ].join('\n');
}

/**
 * Acrescenta o bloco à mensagem de sistema (a primeira). Sem bloco: as mensagens como vieram.
 *
 * @param {{ role: string, content: string }[]} mensagens
 * @param {string | null} bloco
 */
export function comAgendaDoCliente(mensagens, bloco) {
  if (!bloco) {
    return mensagens;
  }

  return mensagens.map((mensagem, indice) =>
    indice === 0 && mensagem.role === PAPEIS_DA_IA.SISTEMA
      ? { ...mensagem, content: `${mensagem.content}\n\n${bloco}` }
      : mensagem,
  );
}
