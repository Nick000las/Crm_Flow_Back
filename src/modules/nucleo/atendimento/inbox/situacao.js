/**
 * @file Data do adiamento da conversa (S2-G05, INB-15), em função pura: os atalhos (1 hora,
 * amanhã às 09:00, próxima segunda às 09:00) no fuso do tenant. Sem I/O: o relógio e o fuso
 * entram por parâmetro, então o teste fixa os dois.
 */
import { ADIAMENTO, ATALHOS_DE_ADIAMENTO } from './situacao.constants.js';

const UMA_HORA_MS = 3_600_000;
const MS_POR_SEGUNDO = 1_000;
const DIAS_DA_SEMANA = 7;
/** Dias em `Intl` (`Sun` = 0), o nome que o formatador devolve. */
const NOMES_DOS_DIAS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/**
 * Data civil (ano, mês, dia e dia da semana) do instante no fuso dado.
 *
 * @param {Date} instante
 * @param {string} fuso  nome IANA
 */
function dataLocal(instante, fuso) {
  const partes = new Intl.DateTimeFormat('en-US', {
    timeZone: fuso,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
    hourCycle: 'h23',
  }).formatToParts(instante);
  const campos = Object.fromEntries(partes.map((parte) => [parte.type, parte.value]));

  return {
    ano: Number(campos.year),
    mes: Number(campos.month),
    dia: Number(campos.day),
    diaDaSemana: NOMES_DOS_DIAS.indexOf(campos.weekday),
  };
}

/**
 * Quanto o relógio do fuso está à frente do UTC no instante (em ms). Mede pelo próprio formatador,
 * então vale para qualquer fuso IANA, com ou sem horário de verão.
 *
 * @param {number} instanteMs
 * @param {string} fuso
 */
function deslocamentoDoFuso(instanteMs, fuso) {
  const instante = new Date(instanteMs);
  const partes = new Intl.DateTimeFormat('en-US', {
    timeZone: fuso,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(instante);
  const campos = Object.fromEntries(partes.map((parte) => [parte.type, Number(parte.value)]));
  const comoUtc = Date.UTC(
    campos.year,
    campos.month - 1,
    campos.day,
    campos.hour,
    campos.minute,
    campos.second,
  );

  return comoUtc - Math.floor(instanteMs / MS_POR_SEGUNDO) * MS_POR_SEGUNDO;
}

/**
 * O instante em que o relógio do fuso marca `hora:00` no dia civil dado.
 *
 * @param {{ ano: number, mes: number, dia: number }} data
 * @param {number} hora
 * @param {string} fuso
 */
function instanteNoFuso({ ano, mes, dia }, hora, fuso) {
  const chute = Date.UTC(ano, mes - 1, dia, hora);
  const primeiro = chute - deslocamentoDoFuso(chute, fuso);

  return new Date(chute - deslocamentoDoFuso(primeiro, fuso));
}

/**
 * Dia civil `n` dias depois do dado (a aritmética de datas do UTC, sem fuso).
 *
 * @param {{ ano: number, mes: number, dia: number }} data
 * @param {number} n
 */
function somarDias({ ano, mes, dia }, n) {
  const d = new Date(Date.UTC(ano, mes - 1, dia + n));

  return { ano: d.getUTCFullYear(), mes: d.getUTCMonth() + 1, dia: d.getUTCDate() };
}

/**
 * A data do atalho. "1h" é uma hora a partir de agora; "amanha" é o dia seguinte às 09:00 do fuso;
 * "proxima_semana" é a próxima segunda-feira estritamente depois de hoje, às 09:00 do fuso.
 *
 * @param {string} atalho  um de `ATALHOS_DE_ADIAMENTO`
 * @param {Date} agora
 * @param {string} fuso  nome IANA do tenant
 * @returns {Date}
 */
export function instanteDoAtalho(atalho, agora, fuso) {
  if (atalho === ATALHOS_DE_ADIAMENTO.UMA_HORA) {
    return new Date(agora.getTime() + UMA_HORA_MS);
  }

  const hoje = dataLocal(agora, fuso);
  const data =
    atalho === ATALHOS_DE_ADIAMENTO.AMANHA
      ? somarDias(hoje, 1)
      : somarDias(hoje, (1 - hoje.diaDaSemana + DIAS_DA_SEMANA) % DIAS_DA_SEMANA || DIAS_DA_SEMANA);

  return instanteNoFuso(data, ADIAMENTO.HORA_DO_RETORNO, fuso);
}
