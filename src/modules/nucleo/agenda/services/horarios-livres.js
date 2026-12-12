/**
 * @file Função pura de horários livres (S2-B01, docs/produto/agenda.md): dado o expediente, os
 * bloqueios, os agendamentos, o serviço e a regra AG-06, devolve os inícios possíveis numa janela.
 * Não lê banco, não cria agendamento e não consulta o relógio: `agora` entra como parâmetro.
 * `avaliarHorario` (S2-B02) confere UM início pedido com as mesmas regras e diz o motivo quando
 * ele não serve; é o que a reserva do C14 usa dentro da trava do recurso.
 */
import {
  MOTIVOS_DE_INDISPONIBILIDADE,
  PASSO_MINIMO_MINUTOS,
  REGRA_PADRAO,
  TEMPO,
} from '../constants.js';
import {
  chaveDoDia,
  chaveDoDiaLocal,
  diaDaSemana,
  diaSeguinte,
  instanteLocal,
  partesLocais,
} from './fuso.js';

/**
 * @typedef {Date | string | number} Instante  `Date`, ISO 8601 com fuso ou ms desde a época
 *
 * @typedef {object} EntradaDeHorarios
 * @property {string} fuso  IANA do tenant; o expediente e o "dia" do limite seguem este relógio
 * @property {{ inicio: Instante, fim: Instante }} janela  só saem horários que cabem inteiros nela
 * @property {Instante} agora  o instante de referência das antecedências
 * @property {{ duracaoMinutos: number, intervaloMinutos?: number }} servico
 * @property {{ diaSemana: number, inicioMinutos: number, fimMinutos: number }[]} expediente
 *   semanal do recurso, em minutos desde a meia-noite local (0 = domingo; fim até 1440)
 * @property {{ inicio: Instante, fim: Instante }[]} [bloqueios]  férias, feriados, pontuais
 * @property {{ inicio: Instante, fim: Instante, intervaloMinutos?: number }[]} [agendamentos]
 *   agendamentos ativos do recurso: ocupam o horário (mais o intervalo próprio) e contam no
 *   limite por dia. Mande todos os do dia local de cada ponta da janela, não só os da janela
 * @property {{ inicio: Instante, fim: Instante }[]} [ocupacoes]  ocupado de fora (ex.: Google
 *   Agenda): ocupa o horário, mas não conta no limite por dia
 * @property {{ antecedenciaMinimaMinutos: number, antecedenciaMaximaDias: number | null,
 *   limitePorDia: number | null }} [regra]  AG-06; `null` = sem limite (padrão: `REGRA_PADRAO`)
 * @property {number} [passoMinutos]  distância entre inícios oferecidos (padrão: a duração)
 *
 * @typedef {object} HorarioLivre
 * @property {string} inicio  ISO 8601 em UTC
 * @property {string} fim  ISO 8601 em UTC (início + duração; o intervalo não aparece)
 * @property {string} data  dia local `AAAA-MM-DD` no fuso do tenant
 */

function paraMs(instante, campo) {
  const ms = instante instanceof Date ? instante.getTime() : new Date(instante).getTime();

  if (Number.isNaN(ms)) {
    throw new RangeError(`Instante inválido em "${campo}"`);
  }

  return ms;
}

function intervaloEmMs(item, campo, extraMs = 0) {
  const inicio = paraMs(item.inicio, `${campo}.inicio`);
  const fim = paraMs(item.fim, `${campo}.fim`);

  if (fim <= inicio) {
    throw new RangeError(`"${campo}" termina antes de começar`);
  }

  return { inicio, fim: fim + extraMs };
}

function sobrepoe(a, b) {
  return a.inicio < b.fim && b.inicio < a.fim;
}

function validarServico({ duracaoMinutos, intervaloMinutos = 0 }, passo) {
  if (!Number.isInteger(duracaoMinutos) || duracaoMinutos <= 0) {
    throw new RangeError('A duração do serviço deve ser um inteiro positivo de minutos');
  }

  if (!Number.isInteger(intervaloMinutos) || intervaloMinutos < 0) {
    throw new RangeError('O intervalo do serviço deve ser um inteiro de minutos, sem negativo');
  }

  if (!Number.isInteger(passo) || passo < PASSO_MINIMO_MINUTOS) {
    throw new RangeError(`O passo deve ser de, no mínimo, ${PASSO_MINIMO_MINUTOS} minutos`);
  }
}

/** Dias do calendário local que a janela toca, do primeiro ao último. */
function diasDaJanela(janela, fuso) {
  const dias = [];
  const ultimo = chaveDoDiaLocal(janela.fim - 1, fuso);
  let dia = partesLocais(janela.inicio, fuso);

  while (chaveDoDia(dia) <= ultimo) {
    dias.push({ ano: dia.ano, mes: dia.mes, dia: dia.dia });
    dia = diaSeguinte(dia);
  }

  return dias;
}

/** Quantos agendamentos ativos há em cada dia local (`AAAA-MM-DD`). */
function contarPorDia(agendamentos, fuso) {
  const contagem = new Map();

  for (const agendamento of agendamentos) {
    const chave = chaveDoDiaLocal(agendamento.inicio, fuso);

    contagem.set(chave, (contagem.get(chave) ?? 0) + 1);
  }

  return contagem;
}

/**
 * Horários livres de um recurso para um serviço, em ordem. Um início vale quando o atendimento
 * (duração) cabe num intervalo do expediente e na janela, não cruza bloqueio, não encosta em
 * agendamento ou ocupação (contando o intervalo depois de cada um), respeita a antecedência
 * mínima e a máxima e o dia ainda não bateu o limite de agendamentos.
 *
 * Regras de tempo:
 * - o expediente é lido no relógio local do `fuso`, então 09:00 é 09:00 também no horário de
 *   verão; hora que não existe naquele dia (salto do relógio) não gera horário;
 * - o dia do limite por dia é o dia local do início do agendamento (não o dia em UTC);
 * - expediente que passa da meia-noite se cadastra em dois dias (18:00-24:00 e 00:00-02:00);
 * - a antecedência mínima vale para o início (`início >= agora + mínima`) e a máxima também
 *   (`início <= agora + máxima em dias de 24 h`).
 *
 * @param {EntradaDeHorarios} entrada
 * @returns {HorarioLivre[]}
 */
export function calcularHorariosLivres(entrada) {
  const { fuso, servico, expediente, passoMinutos = servico.duracaoMinutos } = entrada;
  const regra = entrada.regra ?? REGRA_PADRAO;

  validarServico(servico, passoMinutos);

  const janela = intervaloEmMs(entrada.janela, 'janela');
  const agora = paraMs(entrada.agora, 'agora');
  const duracaoMs = servico.duracaoMinutos * TEMPO.MS_POR_MINUTO;
  const intervaloMs = (servico.intervaloMinutos ?? 0) * TEMPO.MS_POR_MINUTO;
  const passoMs = passoMinutos * TEMPO.MS_POR_MINUTO;
  const primeiroPermitido = agora + regra.antecedenciaMinimaMinutos * TEMPO.MS_POR_MINUTO;
  const ultimoPermitido =
    regra.antecedenciaMaximaDias === null
      ? Number.POSITIVE_INFINITY
      : agora + regra.antecedenciaMaximaDias * TEMPO.MS_POR_DIA;

  const bloqueios = (entrada.bloqueios ?? []).map((item) => intervaloEmMs(item, 'bloqueios'));
  const agendamentos = (entrada.agendamentos ?? []).map((item) => ({
    ...intervaloEmMs(item, 'agendamentos', (item.intervaloMinutos ?? 0) * TEMPO.MS_POR_MINUTO),
    inicioReal: paraMs(item.inicio, 'agendamentos.inicio'),
  }));
  const ocupacoes = (entrada.ocupacoes ?? []).map((item) => intervaloEmMs(item, 'ocupacoes'));
  const ocupados = [...agendamentos, ...ocupacoes];
  const porDia = contarPorDia(
    agendamentos.map((item) => ({ inicio: item.inicioReal })),
    fuso,
  );

  const turnos = [...expediente].sort((a, b) => a.inicioMinutos - b.inicioMinutos);
  const horarios = [];

  for (const dia of diasDaJanela(janela, fuso)) {
    const chave = chaveDoDia(dia);

    if (regra.limitePorDia !== null && (porDia.get(chave) ?? 0) >= regra.limitePorDia) {
      continue;
    }

    for (const turno of turnos.filter((item) => item.diaSemana === diaDaSemana(dia))) {
      const abre = instanteLocal(dia, turno.inicioMinutos, fuso);
      const fecha = instanteLocal(dia, turno.fimMinutos, fuso);

      if (abre === null || fecha === null) {
        continue;
      }

      for (let inicio = abre; inicio + duracaoMs <= fecha; inicio += passoMs) {
        const atendimento = { inicio, fim: inicio + duracaoMs };
        const comIntervalo = { inicio, fim: atendimento.fim + intervaloMs };
        const livre =
          atendimento.inicio >= janela.inicio &&
          atendimento.fim <= janela.fim &&
          inicio >= primeiroPermitido &&
          inicio <= ultimoPermitido &&
          !bloqueios.some((bloqueio) => sobrepoe(atendimento, bloqueio)) &&
          !ocupados.some((ocupado) => sobrepoe(comIntervalo, ocupado));

        if (livre) {
          horarios.push({
            inicio: new Date(atendimento.inicio).toISOString(),
            fim: new Date(atendimento.fim).toISOString(),
            data: chave,
          });
        }
      }
    }
  }

  return horarios;
}

/** Se o atendimento cabe inteiro num turno do expediente do dia local em que começa. */
function cabeNoExpediente(atendimento, expediente, fuso) {
  const partes = partesLocais(atendimento.inicio, fuso);
  const dia = { ano: partes.ano, mes: partes.mes, dia: partes.dia };

  return expediente.some((turno) => {
    if (turno.diaSemana !== diaDaSemana(dia)) {
      return false;
    }

    const abre = instanteLocal(dia, turno.inicioMinutos, fuso);
    const fecha = instanteLocal(dia, turno.fimMinutos, fuso);

    return (
      abre !== null && fecha !== null && atendimento.inicio >= abre && atendimento.fim <= fecha
    );
  });
}

/**
 * Confere um início pedido com as regras de `calcularHorariosLivres`, sem grade: qualquer minuto
 * dentro do expediente serve. Os motivos saem nesta ordem (o primeiro que pega):
 * `passado`, `antecedencia_minima`, `antecedencia_maxima`, `fora_do_expediente`, `bloqueado`,
 * `ocupado` (contando o intervalo depois deste e o de cada agendamento) e `limite_do_dia`.
 *
 * @param {Omit<EntradaDeHorarios, 'janela' | 'passoMinutos'> & { inicio: Instante }} entrada
 * @returns {{ livre: true, inicio: string, fim: string, data: string } |
 *   { livre: false, motivo: string }}
 */
export function avaliarHorario(entrada) {
  const { fuso, servico, expediente } = entrada;
  const regra = entrada.regra ?? REGRA_PADRAO;
  const motivos = MOTIVOS_DE_INDISPONIBILIDADE;

  validarServico(servico, PASSO_MINIMO_MINUTOS);

  const inicio = paraMs(entrada.inicio, 'inicio');
  const agora = paraMs(entrada.agora, 'agora');
  const atendimento = { inicio, fim: inicio + servico.duracaoMinutos * TEMPO.MS_POR_MINUTO };
  const comIntervalo = {
    inicio,
    fim: atendimento.fim + (servico.intervaloMinutos ?? 0) * TEMPO.MS_POR_MINUTO,
  };
  const bloqueios = (entrada.bloqueios ?? []).map((item) => intervaloEmMs(item, 'bloqueios'));
  const agendamentos = (entrada.agendamentos ?? []).map((item) => ({
    ...intervaloEmMs(item, 'agendamentos', (item.intervaloMinutos ?? 0) * TEMPO.MS_POR_MINUTO),
    inicioReal: paraMs(item.inicio, 'agendamentos.inicio'),
  }));
  const ocupados = [
    ...agendamentos,
    ...(entrada.ocupacoes ?? []).map((item) => intervaloEmMs(item, 'ocupacoes')),
  ];
  const chave = chaveDoDiaLocal(inicio, fuso);
  const doDia = agendamentos.filter((item) => chaveDoDiaLocal(item.inicioReal, fuso) === chave);

  const recusas = [
    [inicio < agora, motivos.PASSADO],
    [
      inicio < agora + regra.antecedenciaMinimaMinutos * TEMPO.MS_POR_MINUTO,
      motivos.ANTECEDENCIA_MINIMA,
    ],
    [
      regra.antecedenciaMaximaDias !== null &&
        inicio > agora + regra.antecedenciaMaximaDias * TEMPO.MS_POR_DIA,
      motivos.ANTECEDENCIA_MAXIMA,
    ],
    [!cabeNoExpediente(atendimento, expediente, fuso), motivos.FORA_DO_EXPEDIENTE],
    [bloqueios.some((bloqueio) => sobrepoe(atendimento, bloqueio)), motivos.BLOQUEADO],
    [ocupados.some((ocupado) => sobrepoe(comIntervalo, ocupado)), motivos.OCUPADO],
    [regra.limitePorDia !== null && doDia.length >= regra.limitePorDia, motivos.LIMITE_DO_DIA],
  ];
  const recusa = recusas.find(([pega]) => pega);

  if (recusa) {
    return { livre: false, motivo: recusa[1] };
  }

  return {
    livre: true,
    inicio: new Date(atendimento.inicio).toISOString(),
    fim: new Date(atendimento.fim).toISOString(),
    data: chave,
  };
}
