/**
 * @file A matemática do financeiro (M7.1), sem banco: divisão em parcelas, vencimento de cada
 * ocorrência de uma série, quais ocorrências o job cria e a situação de um lançamento.
 */
import { FREQUENCIAS, LIMITES, STATUS_DO_LANCAMENTO } from '../constants.js';

const MESES_NO_ANO = 12;
const DIAS_NA_SEMANA = 7;
const DIAS_NA_QUINZENA = 14;
const DIAS = Object.freeze({
  [FREQUENCIAS.SEMANAL]: DIAS_NA_SEMANA,
  [FREQUENCIAS.QUINZENAL]: DIAS_NA_QUINZENA,
});
const MESES = Object.freeze({ [FREQUENCIAS.MENSAL]: 1, [FREQUENCIAS.ANUAL]: MESES_NO_ANO });
const TAMANHO_DO_DIA_ISO = 10;

/**
 * Divide o total em `quantidade` parcelas inteiras; a sobra de centavos vai na primeira
 * (decisão do dono). Ex.: 10.000 em 3 → 3.334, 3.333, 3.333.
 *
 * @param {number} totalCentavos
 * @param {number} quantidade
 * @returns {number[]}
 */
export function dividirParcelas(totalCentavos, quantidade) {
  const base = Math.floor(totalCentavos / quantidade);
  const sobra = totalCentavos - base * quantidade;

  return Array.from({ length: quantidade }, (_, indice) => (indice === 0 ? base + sobra : base));
}

/** @param {string} dia `AAAA-MM-DD` */
export const emUtc = (dia) => new Date(`${dia}T00:00:00Z`);

/** @param {Date} data */
export const paraDia = (data) => data.toISOString().slice(0, TAMANHO_DO_DIA_ISO);

/**
 * Soma meses a um dia; se o mês de chegada for mais curto, cai no último dia dele.
 *
 * @param {string} dia
 * @param {number} meses
 */
function somarMeses(dia, meses) {
  const data = emUtc(dia);
  const alvo = new Date(Date.UTC(data.getUTCFullYear(), data.getUTCMonth() + meses, 1));
  const ultimoDia = new Date(
    Date.UTC(alvo.getUTCFullYear(), alvo.getUTCMonth() + 1, 0),
  ).getUTCDate();

  alvo.setUTCDate(Math.min(data.getUTCDate(), ultimoDia));

  return paraDia(alvo);
}

/**
 * Vencimento da ocorrência `ordem` de uma série: a âncora mais `ordem - ancoraOrdem` períodos,
 * sempre contados da âncora (o dia 31 volta depois de passar por fevereiro).
 *
 * @param {{ frequencia: string, ancora: string, ancoraOrdem: number }} serie
 * @param {number} ordem
 * @returns {string}
 */
export function vencimentoDaOcorrencia({ frequencia, ancora, ancoraOrdem }, ordem) {
  const passos = ordem - ancoraOrdem;

  if (DIAS[frequencia]) {
    const data = emUtc(ancora);

    data.setUTCDate(data.getUTCDate() + passos * DIAS[frequencia]);

    return paraDia(data);
  }

  return somarMeses(ancora, passos * MESES[frequencia]);
}

/**
 * O primeiro vencimento mais antigo que uma recorrência aceita: 1 mês antes de hoje, com o mês
 * curto no último dia (decisão do dono, 20/12). Assim a série nasce com poucas ocorrências
 * passadas e as 12 futuras de uma vez.
 *
 * @param {string} hoje
 * @returns {string}
 */
export function primeiroVencimentoDaRecorrencia(hoje) {
  return somarMeses(hoje, -1);
}

/**
 * As ocorrências que faltam criar numa série, a partir da última ordem já criada (mesmo as da
 * lixeira, que não voltam). A recorrência fica com `LIMITES.OCORRENCIAS_A_FRENTE` ocorrências de
 * hoje em diante; para no término (inclusive), na série encerrada e, no parcelamento, no total de
 * parcelas. Ocorrências passadas que faltem (job parado) também são criadas.
 *
 * @param {{
 *   frequencia: string, ancora: string, ancoraOrdem: number,
 *   termino?: string | null, encerradaAposOrdem?: number | null, totalParcelas?: number | null,
 * }} serie
 * @param {{ ultimaOrdem: number, futuras: number, hoje: string }} estado
 * @returns {{ ordem: number, vencimento: string }[]}
 */
export function ocorrenciasAGerar(serie, { ultimaOrdem, futuras, hoje }) {
  const geradas = [];
  let aFrente = futuras;

  for (
    let ordem = ultimaOrdem + 1;
    aFrente < LIMITES.OCORRENCIAS_A_FRENTE && geradas.length < LIMITES.MAX_GERADAS_POR_RODADA;
    ordem += 1
  ) {
    if (serie.totalParcelas && ordem > serie.totalParcelas) {
      break;
    }

    if (serie.encerradaAposOrdem !== null && serie.encerradaAposOrdem !== undefined) {
      if (ordem > serie.encerradaAposOrdem) {
        break;
      }
    }

    const vencimento = vencimentoDaOcorrencia(serie, ordem);

    if (serie.termino && vencimento > serie.termino) {
      break;
    }

    geradas.push({ ordem, vencimento });

    if (vencimento >= hoje) {
      aFrente += 1;
    }
  }

  return geradas;
}

/**
 * Status do lançamento a partir do que as baixas ativas abateram (valor + desconto).
 *
 * @param {{ valorCentavos: number, abatidoCentavos: number, vencimento: string }} lancamento
 * @param {string} hoje `AAAA-MM-DD` no fuso do tenant
 * @returns {{ status: string, saldoCentavos: number, atrasado: boolean }}
 */
export function situacaoDoLancamento({ valorCentavos, abatidoCentavos, vencimento }, hoje) {
  const saldoCentavos = Math.max(valorCentavos - abatidoCentavos, 0);
  let status = STATUS_DO_LANCAMENTO.ABERTO;

  if (saldoCentavos === 0) {
    status = STATUS_DO_LANCAMENTO.QUITADO;
  } else if (abatidoCentavos > 0) {
    status = STATUS_DO_LANCAMENTO.PARCIAL;
  }

  return { status, saldoCentavos, atrasado: saldoCentavos > 0 && vencimento < hoje };
}
