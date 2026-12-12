/**
 * @file Porta das ferramentas do bot para a agenda (S2-B02, C14): a API pública da agenda pelo
 * registro (nunca por import do módulo), a tradução dos erros dela para o motor (C13) e os
 * rótulos dos horários em linguagem do cliente ("qua, 16/12 às 14:00").
 */
import { obterApiPublica } from '#core/registry/modules.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { CODIGOS_DA_FERRAMENTA } from '../constants.js';
import { ErroDeFerramenta } from '../erros.js';
import {
  DEPENDENCIAS_DA_AGENDA,
  DIAS_DA_SEMANA,
  FORMATO_DO_DIA,
  LIMITES_DA_AGENDA_NO_BOT as L,
  MOTIVOS_DA_RECUSA,
} from './constants.js';

/**
 * A API pública da agenda (C14). Módulo fora do registro é falha da execução.
 *
 * @returns {Record<string, (...args: any[]) => Promise<any>>}
 */
export function apiDaAgenda() {
  try {
    return /** @type {any} */ (obterApiPublica(DEPENDENCIAS_DA_AGENDA.MODULO));
  } catch (erro) {
    throw new ErroDeFerramenta(CODIGOS_DA_FERRAMENTA.FALHA_NA_EXECUCAO, { cause: erro });
  }
}

/**
 * O motivo do 409 de horário indisponível do C14, ou `null` se o erro é outro.
 *
 * @param {unknown} erro
 * @returns {string | null}
 */
export function motivoDaIndisponibilidade(erro) {
  const e = /** @type {{ statusCode?: number, details?: { motivo?: unknown } } | null} */ (erro);
  const motivo = e?.details?.motivo;

  return e?.statusCode === HTTP_STATUS.CONFLICT &&
    typeof motivo === 'string' &&
    Object.hasOwn(MOTIVOS_DA_RECUSA, motivo)
    ? motivo
    : null;
}

/**
 * Erro da agenda → erro do motor: 400 e 404 (nome que não existe, horário mal escrito, serviço
 * que o profissional não faz) viram `entrada_invalida` com os campos (só os nomes); o resto,
 * falha. Nunca leva a mensagem original.
 *
 * @param {unknown} erro
 * @returns {never}
 */
export function lancarComoErroDeFerramenta(erro) {
  if (erro instanceof ErroDeFerramenta) {
    throw erro;
  }

  const e = /** @type {{ statusCode?: number, fields?: Record<string, unknown> } | null} */ (erro);

  if (e?.statusCode === HTTP_STATUS.BAD_REQUEST || e?.statusCode === HTTP_STATUS.NOT_FOUND) {
    throw new ErroDeFerramenta(CODIGOS_DA_FERRAMENTA.ENTRADA_INVALIDA, {
      campos: Object.keys(e.fields ?? {}),
      cause: erro,
    });
  }

  throw new ErroDeFerramenta(CODIGOS_DA_FERRAMENTA.FALHA_NA_EXECUCAO, { cause: erro });
}

const dois = (numero) => String(numero).padStart(L.CASAS, '0');

/**
 * `qua, 16/12 às 14:00` (com o profissional, se pedido).
 *
 * @param {{ data: string, hora: string, recursoNome?: string }} horario  `data` é o dia local
 * @param {{ comProfissional?: boolean }} [opcoes]
 */
export function rotuloDoHorario(horario, { comProfissional = false } = {}) {
  const [ano, mes, dia] = horario.data.split('-').map(Number);
  const semana = DIAS_DA_SEMANA[new Date(Date.UTC(ano, mes - 1, dia)).getUTCDay()];
  const com = comProfissional && horario.recursoNome ? ` com ${horario.recursoNome}` : '';

  return `${semana}, ${dois(dia)}/${dois(mes)} às ${horario.hora}${com}`;
}

/**
 * O horário pedido como a pessoa lê: `AAAA-MM-DDTHH:MM` vira `16/12/2026 às 14:00`; o resto
 * (ISO com fuso) fica como veio.
 *
 * @param {string} texto
 */
export function horarioPedidoLegivel(texto) {
  const [data, hora = ''] = String(texto).split('T');

  if (!FORMATO_DO_DIA.test(data) || !/^\d{2}:\d{2}$/u.test(hora)) {
    return String(texto);
  }

  const [ano, mes, dia] = data.split('-');

  return `${dia}/${mes}/${ano} às ${hora}`;
}

/**
 * Soma dias a um horário do pedido mantendo o formato: com fuso, pelo instante; sem fuso (hora
 * local) ou só o dia, no calendário (a agenda lê no fuso do negócio).
 *
 * @param {string} texto
 * @param {number} dias
 */
export function somarDias(texto, dias) {
  const temFuso = /(?:Z|[+-]\d{2}:\d{2})$/u.test(texto);

  if (temFuso) {
    return new Date(new Date(texto).getTime() + dias * L.MS_POR_DIA).toISOString();
  }

  const [data, hora] = texto.split('T');
  const [ano, mes, dia] = data.split('-').map(Number);
  const nova = new Date(Date.UTC(ano, mes - 1, dia + dias));
  const dia2 = `${nova.getUTCFullYear()}-${dois(nova.getUTCMonth() + 1)}-${dois(nova.getUTCDate())}`;

  return hora === undefined ? dia2 : `${dia2}T${hora}`;
}
