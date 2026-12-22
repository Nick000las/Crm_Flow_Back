/**
 * @file Horários nas ferramentas de agenda do bot (S2-B02, S2-B05): comparar o horário pedido com
 * o que a agenda devolve, buscar até três alternativas livres e montar a recusa em linguagem do
 * cliente. Usado por agendar, remarcar e pela leitura das reservas da conversa.
 */
import { rotuloDoHorario, somarDias } from './api-da-agenda.js';
import {
  LIMITES_DA_AGENDA_NO_BOT as L,
  MOTIVOS_DA_RECUSA,
  MOTIVOS_QUE_BUSCAM_DE_AGORA,
  TEXTOS_DA_AGENDA_NO_BOT as T,
} from './constants.js';

const COM_FUSO = /(?:Z|[+-]\d{2}:\d{2})$/u;

/**
 * O horário da agenda é o pedido? Com fuso, pelo instante; na hora local, pelo dia e a hora
 * locais que a agenda devolve (ela converte no fuso do negócio).
 *
 * @param {{ inicio: string, data: string, hora: string }} horario
 * @param {string} pedido
 */
export function mesmoHorario(horario, pedido) {
  if (COM_FUSO.test(pedido)) {
    return new Date(horario.inicio).getTime() === new Date(pedido).getTime();
  }

  const [data, hora] = pedido.split('T');

  return horario.data === data && horario.hora === /^\d{2}:\d{2}/u.exec(hora ?? '')?.[0];
}

/**
 * Até três horários livres para oferecer no lugar do pedido: a partir do horário pedido, ou de
 * agora quando o pedido já passou ou está fora da antecedência. Erro na busca: nenhuma (a recusa
 * sai do mesmo jeito).
 *
 * @param {Record<string, any>} api  a API pública da agenda
 * @param {string} tenantId
 * @param {{ recursoId?: string | null, recursoIds?: string[], servicoId?: string | null,
 *   duracaoMinutos?: number,
 *   inicio: string, motivo: string, comProfissional: boolean }} pedido
 * @returns {Promise<{ inicio: string, rotulo: string }[]>}
 */
export async function buscarAlternativas(api, tenantId, pedido) {
  const deAgora = MOTIVOS_QUE_BUSCAM_DE_AGORA.includes(pedido.motivo);
  const de = deAgora ? new Date() : pedido.inicio;
  const ate = deAgora
    ? new Date(Date.now() + L.DIAS_PADRAO * L.MS_POR_DIA)
    : somarDias(pedido.inicio, L.DIAS_PADRAO);

  try {
    const { horarios } = await api.consultarDisponibilidade(tenantId, {
      recursoId: pedido.recursoId ?? undefined,
      // S3-A05: sem profissional, só os da unidade escolhida.
      recursoIds: pedido.recursoId ? undefined : pedido.recursoIds,
      servicoId: pedido.servicoId ?? undefined,
      duracaoMinutos: pedido.servicoId ? undefined : pedido.duracaoMinutos,
      de,
      ate,
      limite: L.ALTERNATIVAS,
    });

    return horarios.map((horario) => ({
      inicio: horario.inicio,
      rotulo: rotuloDoHorario(horario, { comProfissional: pedido.comProfissional }),
    }));
  } catch {
    // Sem alternativa não derruba a recusa (ex.: o fim da janela passou da antecedência máxima).
    return [];
  }
}

/**
 * A frase da recusa: o motivo e as opções (ou que não há outra livre).
 *
 * @param {string} motivo  um de `MOTIVOS_DA_RECUSA`
 * @param {{ rotulo: string }[]} opcoes
 */
export function textoDaRecusa(motivo, opcoes) {
  const lista =
    opcoes.length > 0
      ? `${T.ALTERNATIVAS} ${opcoes.map((item) => item.rotulo).join('; ')}.`
      : T.SEM_ALTERNATIVA;

  return `${MOTIVOS_DA_RECUSA[motivo]} ${lista}`;
}
