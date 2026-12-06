/**
 * @file Função pura do S1-G05: há humano no horário de atendimento, no fuso da empresa?
 */

/**
 * @typedef {{
 *   fuso: string,
 *   semana: { dia: number, intervalos: { inicio: string, fim: string }[] }[],
 *   feriados: { data: string, nome: string }[],
 * }} HorarioDeAtendimento
 */
import { DIAS_DA_SEMANA, TEMPO } from './constants.js';

const {
  MINUTOS_POR_HORA,
  MINUTOS_POR_DIA,
  MS_POR_MINUTO,
  MS_POR_DIA,
  DIAS_DA_BUSCA,
  AJUSTES_DO_OFFSET,
} = TEMPO;
const ZEROS_DO_DIA = 2;

/** @param {number} n */
const doisDigitos = (n) => String(n).padStart(ZEROS_DO_DIA, '0');

/**
 * `HH:MM` → minutos desde 00:00; `NaN` se inválido.
 *
 * @param {string} hhmm
 */
function minutosDe(hhmm) {
  const [, hora, minuto] = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhmm) ?? [];

  return hora === undefined ? Number.NaN : Number(hora) * MINUTOS_POR_HORA + Number(minuto);
}

/**
 * Data e hora de parede do instante no fuso IANA.
 *
 * @param {Date} instante
 * @param {string} fuso
 */
function partesNoFuso(instante, fuso) {
  const partes = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: fuso,
      hourCycle: 'h23',
      weekday: 'short',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    })
      .formatToParts(instante)
      .map(({ type, value }) => [type, value]),
  );

  return {
    data: `${partes.year}-${partes.month}-${partes.day}`,
    dia: DIAS_DA_SEMANA[/** @type {keyof typeof DIAS_DA_SEMANA} */ (partes.weekday)],
    minutos: Number(partes.hour) * MINUTOS_POR_HORA + Number(partes.minute),
  };
}

/**
 * Soma dias a uma data `AAAA-MM-DD` (calendário, sem fuso).
 *
 * @param {string} data
 * @param {number} dias
 * @returns {{ data: string, dia: number }}
 */
function somarDias(data, dias) {
  const base = new Date(`${data}T00:00:00Z`).getTime() + dias * MS_POR_DIA;
  const resultado = new Date(base);

  return {
    data: `${resultado.getUTCFullYear()}-${doisDigitos(resultado.getUTCMonth() + 1)}-${doisDigitos(resultado.getUTCDate())}`,
    dia: resultado.getUTCDay(),
  };
}

/**
 * Instante em que a hora de parede `data` + `minutos` ocorre no fuso (ajusta o offset, que
 * muda com horário de verão).
 *
 * @param {string} data
 * @param {number} minutos
 * @param {string} fuso
 */
function instanteDaParede(data, minutos, fuso) {
  const alvo = new Date(`${data}T00:00:00Z`).getTime() + minutos * MS_POR_MINUTO;
  let chute = alvo;

  for (let i = 0; i < AJUSTES_DO_OFFSET; i += 1) {
    const vista = partesNoFuso(new Date(chute), fuso);
    const naParede = new Date(`${vista.data}T00:00:00Z`).getTime() + vista.minutos * MS_POR_MINUTO;

    chute += alvo - naParede;
  }

  return new Date(chute);
}

/**
 * Intervalos válidos (`inicio < fim`) do dia da semana, em minutos e ordenados.
 *
 * @param {HorarioDeAtendimento} horario
 * @param {number} dia
 */
function intervalosDoDia(horario, dia) {
  return horario.semana
    .filter((item) => item.dia === dia)
    .flatMap((item) => item.intervalos)
    .map(({ inicio, fim }) => ({ inicio: minutosDe(inicio), fim: minutosDe(fim) }))
    .filter(({ inicio, fim }) => inicio < fim && fim <= MINUTOS_POR_DIA)
    .sort((a, b) => a.inicio - b.inicio);
}

/**
 * @param {HorarioDeAtendimento} horario
 * @param {string} data
 */
const ehFeriado = (horario, data) => horario.feriados.some((feriado) => feriado.data === data);

/**
 * Próximo início de intervalo depois de `agora`, em ISO; `null` se não há em um ano.
 *
 * @param {HorarioDeAtendimento} horario
 * @param {{ data: string, minutos: number }} hoje
 * @param {Date} agora
 */
function proximaAberturaDepois(horario, hoje, agora) {
  for (let deslocamento = 0; deslocamento <= DIAS_DA_BUSCA; deslocamento += 1) {
    const { data, dia } = somarDias(hoje.data, deslocamento);

    if (ehFeriado(horario, data)) {
      continue;
    }

    const instantes = intervalosDoDia(horario, dia).map(({ inicio }) =>
      instanteDaParede(data, inicio, horario.fuso),
    );
    const proximo = instantes.find((instante) => instante.getTime() > agora.getTime());

    if (proximo) {
      return proximo.toISOString();
    }
  }

  return null;
}

/**
 * Há humano disponível? Sem horário cadastrado (`null`): sim, sem promessa de retorno.
 * Feriado fecha o dia todo; intervalos são `[inicio, fim)`, no fuso do horário.
 *
 * @param {HorarioDeAtendimento | null | undefined} horario
 * @param {Date} [agora]
 * @returns {{ disponivel: boolean, proximaAbertura: string | null }}
 */
export function haHumanoDisponivel(horario, agora = new Date()) {
  if (!horario) {
    return { disponivel: true, proximaAbertura: null };
  }

  const hoje = partesNoFuso(agora, horario.fuso);
  const aberto =
    !ehFeriado(horario, hoje.data) &&
    intervalosDoDia(horario, hoje.dia).some(
      ({ inicio, fim }) => hoje.minutos >= inicio && hoje.minutos < fim,
    );

  if (aberto) {
    return { disponivel: true, proximaAbertura: null };
  }

  return { disponivel: false, proximaAbertura: proximaAberturaDepois(horario, hoje, agora) };
}
