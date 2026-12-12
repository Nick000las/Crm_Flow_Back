/**
 * @file Classificação pura da página de status (M4): o estado de cada componente pelos
 * limiares decididos, o que incidentes e manutenções sobrepõem, o estado geral e a
 * disponibilidade do dia. Sem I/O.
 */
import {
  ESTADO_COMPONENTE,
  ESTADO_INCIDENTE,
  ESTADO_MANUTENCAO,
  GRAVIDADE,
  LIMIARES,
  TEMPOS_STATUS,
  TIPO_INCIDENTE,
} from './constants.js';

const PERCENTUAL = 100;
// Duas casas: arredonda em centésimos de ponto percentual.
const CASAS = 100;

/** @param {string} estado */
const gravidade = (estado) => GRAVIDADE.indexOf(estado);

/**
 * A medição está atrasada quando não há checagem gravada ou a última passou
 * do limite: o monitor pode estar parado, e o estado mostrado é antigo.
 *
 * @param {Date | null | undefined} ultimoMinuto
 * @param {Date} agora
 */
export function medicaoAtrasada(ultimoMinuto, agora) {
  return !ultimoMinuto || agora.getTime() - ultimoMinuto.getTime() > TEMPOS_STATUS.MEDICAO_ATRASADA_MS;
}

/**
 * Pior de uma lista de estados (`operacional` para lista vazia).
 *
 * @param {string[]} estados
 */
export function estadoGeral(estados) {
  return estados.reduce(
    (pior, estado) => (gravidade(estado) > gravidade(pior) ? estado : pior),
    ESTADO_COMPONENTE.OPERACIONAL,
  );
}

/**
 * API, banco e fila: 3 falhas seguidas (esta e as 2 anteriores) = fora; uma
 * ou duas = degradado; resposta acima de 2 s = degradado.
 *
 * @param {{ ok: boolean, latenciaMs: number | null, falhasAnteriores: number }} checagem
 */
export function classificarDisponibilidade({ ok, latenciaMs, falhasAnteriores }) {
  if (!ok) {
    return falhasAnteriores + 1 >= LIMIARES.FALHAS_SEGUIDAS_PARA_FORA
      ? ESTADO_COMPONENTE.FORA
      : ESTADO_COMPONENTE.DEGRADADO;
  }

  return latenciaMs !== null && latenciaMs > LIMIARES.LATENCIA_LENTA_MS
    ? ESTADO_COMPONENTE.DEGRADADO
    : ESTADO_COMPONENTE.OPERACIONAL;
}

/**
 * WhatsApp e IA pela taxa de erro da janela: acima de 5% = degradado, de 25%
 * = parcial, de 90% = fora. Abaixo da amostra mínima, operacional.
 *
 * @param {{ sucessos: number, erros: number }} janela
 */
export function classificarTaxa({ sucessos, erros }) {
  const total = sucessos + erros;

  if (total < LIMIARES.AMOSTRA_MINIMA) {
    return ESTADO_COMPONENTE.OPERACIONAL;
  }

  const taxa = erros / total;

  if (taxa > LIMIARES.TAXA_FORA) {
    return ESTADO_COMPONENTE.FORA;
  }

  if (taxa > LIMIARES.TAXA_PARCIAL) {
    return ESTADO_COMPONENTE.PARCIAL;
  }

  return taxa > LIMIARES.TAXA_DEGRADADO
    ? ESTADO_COMPONENTE.DEGRADADO
    : ESTADO_COMPONENTE.OPERACIONAL;
}

/**
 * A manutenção anda pelo relógio: entra em andamento no início previsto e
 * conclui no fim previsto, se o MASTER não concluiu antes.
 *
 * @param {{ estado: string, inicioPrevisto: Date, fimPrevisto: Date }} manutencao
 * @param {Date} agora
 */
export function estadoDaManutencao({ estado, inicioPrevisto, fimPrevisto }, agora) {
  if (estado === ESTADO_MANUTENCAO.CONCLUIDA || agora >= fimPrevisto) {
    return ESTADO_MANUTENCAO.CONCLUIDA;
  }

  return agora >= inicioPrevisto ? ESTADO_MANUTENCAO.EM_ANDAMENTO : estado;
}

/**
 * @typedef {object} IncidenteParaCalculo
 * @property {string} tipo
 * @property {string} impacto
 * @property {string} estado
 * @property {string[]} componentes
 * @property {Date | null} [inicioPrevisto]
 * @property {Date | null} [fimPrevisto]
 */

/**
 * Estado que a página mostra. Incidente aberto no componente sobrepõe o
 * automático (decisão do dono, 11/12) — vale o pior impacto entre os
 * abertos; senão, manutenção em andamento; senão, o automático.
 *
 * @param {string} componente
 * @param {string} automatico
 * @param {IncidenteParaCalculo[]} incidentes
 * @param {Date} agora
 */
export function estadoPublicado(componente, automatico, incidentes, agora) {
  const doComponente = incidentes.filter((item) => item.componentes.includes(componente));
  const abertos = doComponente.filter(
    (item) => item.tipo === TIPO_INCIDENTE.INCIDENTE && item.estado !== ESTADO_INCIDENTE.RESOLVIDO,
  );

  if (abertos.length > 0) {
    return abertos.reduce(
      (pior, item) => (gravidade(item.impacto) > gravidade(pior) ? item.impacto : pior),
      abertos[0].impacto,
    );
  }

  const emManutencao = doComponente.some(
    (item) =>
      item.tipo === TIPO_INCIDENTE.MANUTENCAO &&
      estadoDaManutencao(
        /** @type {{ estado: string, inicioPrevisto: Date, fimPrevisto: Date }} */ (item),
        agora,
      ) === ESTADO_MANUTENCAO.EM_ANDAMENTO,
  );

  return emManutencao ? ESTADO_COMPONENTE.MANUTENCAO : automatico;
}

/**
 * Disponibilidade do dia, em % com duas casas: minutos operacionais sobre os
 * medidos, sem contar os de manutenção. Sem minuto contável, `null`.
 *
 * @param {{ medidos: number, operacionais: number, manutencao: number }} dia
 * @returns {number | null}
 */
export function disponibilidadeDoDia({ medidos, operacionais, manutencao }) {
  const contaveis = medidos - manutencao;

  if (contaveis <= 0) {
    return null;
  }

  return Math.round((operacionais * PERCENTUAL * CASAS) / contaveis) / CASAS;
}
