/**
 * @file Conversões puras entre instante e relógio local de um fuso IANA (data, dia da semana,
 * minutos do dia), com horário de verão: hora que não existe vira `null`. Sem banco nem HTTP.
 */
import { TEMPO } from '../constants.js';

const formatadores = new Map();

/** @param {string} fuso  nome IANA; lança `RangeError` se não existir */
function formatadorDoFuso(fuso) {
  let formatador = formatadores.get(fuso);

  if (!formatador) {
    formatador = new Intl.DateTimeFormat('en-US', {
      timeZone: fuso,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });

    formatadores.set(fuso, formatador);
  }

  return formatador;
}

/**
 * Data e hora que o relógio do fuso mostra no instante.
 *
 * @param {number} instanteMs  milissegundos desde a época
 * @param {string} fuso
 * @returns {{ ano: number, mes: number, dia: number, hora: number, minuto: number,
 *   segundo: number }}
 */
export function partesLocais(instanteMs, fuso) {
  const partes = {};

  for (const { type, value } of formatadorDoFuso(fuso).formatToParts(new Date(instanteMs))) {
    partes[type] = Number(value);
  }

  return {
    ano: partes.year,
    mes: partes.month,
    dia: partes.day,
    hora: partes.hour,
    minuto: partes.minute,
    segundo: partes.second,
  };
}

/** Diferença, em ms, entre o relógio local e o UTC no instante (positiva a leste de UTC). */
function deslocamentoMs(instanteMs, fuso) {
  const { ano, mes, dia, hora, minuto, segundo } = partesLocais(instanteMs, fuso);
  const localComoUtc = Date.UTC(ano, mes - 1, dia, hora, minuto, segundo);
  const truncado = Math.floor(instanteMs / TEMPO.MS_POR_SEGUNDO) * TEMPO.MS_POR_SEGUNDO;

  return localComoUtc - truncado;
}

/**
 * O instante em que o relógio do fuso marca `minutosDoDia` no dia local. `1440` é a meia-noite
 * seguinte. Hora que não existe (início do horário de verão) devolve `null`; hora repetida
 * (fim do horário de verão) devolve a primeira ocorrência.
 *
 * @param {{ ano: number, mes: number, dia: number }} dia
 * @param {number} minutosDoDia  de 0 a 1440
 * @param {string} fuso
 * @returns {number | null}
 */
export function instanteLocal({ ano, mes, dia }, minutosDoDia, fuso) {
  const alvoComoUtc = Date.UTC(ano, mes - 1, dia, 0, minutosDoDia);
  let instante = alvoComoUtc - deslocamentoMs(alvoComoUtc, fuso);

  instante = alvoComoUtc - deslocamentoMs(instante, fuso);

  const volta = partesLocais(instante, fuso);
  const voltaComoUtc = Date.UTC(
    volta.ano,
    volta.mes - 1,
    volta.dia,
    volta.hora,
    volta.minuto,
    volta.segundo,
  );

  return voltaComoUtc === alvoComoUtc ? instante : null;
}

/** Dia da semana (0 = domingo) de uma data do calendário. */
export function diaDaSemana({ ano, mes, dia }) {
  return new Date(Date.UTC(ano, mes - 1, dia)).getUTCDay();
}

/** O dia seguinte no calendário. */
export function diaSeguinte({ ano, mes, dia }) {
  const proximo = new Date(Date.UTC(ano, mes - 1, dia + 1));

  return {
    ano: proximo.getUTCFullYear(),
    mes: proximo.getUTCMonth() + 1,
    dia: proximo.getUTCDate(),
  };
}

/** Chave `AAAA-MM-DD` de um dia, que ordena como texto. */
export function chaveDoDia({ ano, mes, dia }) {
  const dois = (numero) => String(numero).padStart(TEMPO.CASAS_DATA, '0');

  return `${ano}-${dois(mes)}-${dois(dia)}`;
}

/** Chave `AAAA-MM-DD` do dia local em que o instante cai no fuso. */
export function chaveDoDiaLocal(instanteMs, fuso) {
  return chaveDoDia(partesLocais(instanteMs, fuso));
}
