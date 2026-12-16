/**
 * @file Contas puras do custo mensal (S2-H03): meses, custo da Meta pelo valor que o dono
 * informou e total do mês. Sem banco nem rede.
 */
import {
  CATEGORIAS_DA_META,
  LIMITES_DOS_CUSTOS,
  LISTA_DE_CATEGORIAS_DA_META,
} from './constants.js';

// 1/10000 de real = 1/100 de centavo: o inteiro em escala vira centavos dividindo por 100.
const ESCALA_PARA_CENTAVOS = 100;
const BASE_DOS_MESES = 12;
const CASAS_DOS_CENTAVOS = 4;
const DIGITOS_DO_MES = 2;

/**
 * Os últimos `quantidade` meses (`AAAA-MM`), do atual para trás.
 *
 * @param {string} mesAtual
 * @param {number} quantidade
 * @returns {string[]}
 */
export function ultimosMeses(mesAtual, quantidade) {
  const [ano, mes] = mesAtual.split('-').map(Number);

  return Array.from({ length: quantidade }, (_, i) => {
    const indice = ano * BASE_DOS_MESES + (mes - 1) - i;
    const a = Math.floor(indice / BASE_DOS_MESES);
    const m = (indice % BASE_DOS_MESES) + 1;

    return `${a}-${String(m).padStart(DIGITOS_DO_MES, '0')}`;
  });
}

/**
 * Custo estimado das mensagens do mês: contagem x valor informado, em centavos (2 casas, em
 * inteiros: o valor vai a 1/10000 de real antes da multiplicação). Categoria sem valor não entra.
 *
 * @param {Record<string, number>} contagem  por categoria
 * @param {Record<string, number | null>} valores  reais por mensagem, por categoria
 * @returns {{
 *   porCategoria: { categoria: string, quantidade: number, valorPorMensagem: number | null,
 *     custoCentavos: number | null }[],
 *   custoCentavos: number | null, completo: boolean,
 * }}
 */
export function custoDaMeta(contagem, valores) {
  const escala = LIMITES_DOS_CUSTOS.BASE_DECIMAL ** LIMITES_DOS_CUSTOS.CASAS_DO_VALOR;
  let somaEmEscala = 0;
  let algum = false;
  let completo = true;

  const porCategoria = LISTA_DE_CATEGORIAS_DA_META.map((categoria) => {
    const quantidade = contagem[categoria] ?? 0;
    const valor = valores[categoria] ?? null;

    if (valor === null) {
      completo = completo && quantidade === 0;

      return { categoria, quantidade, valorPorMensagem: null, custoCentavos: null };
    }

    const emEscala = quantidade * Math.round(valor * escala);

    somaEmEscala += emEscala;
    algum = true;

    return {
      categoria,
      quantidade,
      valorPorMensagem: valor,
      custoCentavos: emEscala / ESCALA_PARA_CENTAVOS,
    };
  });

  return {
    porCategoria,
    custoCentavos: algum ? somaEmEscala / ESCALA_PARA_CENTAVOS : null,
    completo,
  };
}

/**
 * Soma de centavos (até 4 casas) sem resto de ponto flutuante.
 *
 * @param {number[]} valores
 */
export function somarCentavos(valores) {
  const fator = LIMITES_DOS_CUSTOS.BASE_DECIMAL ** CASAS_DOS_CENTAVOS;

  return Math.round(valores.reduce((soma, valor) => soma + valor, 0) * fator) / fator;
}

/**
 * Total do mês: IA mais a Meta já estimada. `parcial` quando algum envio ficou sem valor.
 *
 * @param {number} iaCentavos
 * @param {{ custoCentavos: number | null, completo: boolean }} meta
 */
export function totalDoMes(iaCentavos, meta) {
  return {
    totalCentavos: somarCentavos([iaCentavos, meta.custoCentavos ?? 0]),
    parcial: !meta.completo,
  };
}

export { CATEGORIAS_DA_META };
