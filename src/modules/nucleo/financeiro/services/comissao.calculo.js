/**
 * @file A matemática da comissão (M7.4), sem banco: quanto cada baixa gera, qual regra vale,
 * quando vence e a prévia da regra. A prévia usa a mesma conta da baixa real.
 */
import { COMISSAO, TIPOS_DE_CALCULO, VENCIMENTOS_DA_COMISSAO } from '../constants.js';
import { dividirParcelas, emUtc, paraDia } from './calculo.js';

/** 100% em centésimos de ponto percentual. */
const INTEIRO = BigInt(COMISSAO.PARTE_INTEIRA * COMISSAO.CENTESIMOS);
const ZERO = 0n;
const DOIS = 2n;
const MESES_ATE_O_FIM_DO_SEGUINTE = 2;

/** A ordem fixa das regras sobrepostas (decisão do dono, 21/12): a primeira pesa mais. */
const PRIORIDADE = Object.freeze(['profissionalId', 'especialidadeId', 'convenioId', 'categoriaId']);

/**
 * @typedef {{ credito: number, debito: number }} TaxaDeCartao
 * @typedef {{ tipo: 'percentual', percentual: number, abaterCusto?: boolean,
 *   taxaCartao?: TaxaDeCartao } | { tipo: 'fixo', valorCentavos: number }} Calculo
 * @typedef {{ tipo: string, dias?: number, dia?: number }} Vencimento
 * @typedef {{ profissionalId?: string | null, especialidadeId?: string | null,
 *   convenioId?: string | null, categoriaId?: string | null }} Limites
 * @typedef {{ limites: Limites, calculo: Calculo, vencimento: Vencimento }} RegraDeComissao
 * @typedef {{ valorCentavos: number, descontoCentavos: number, forma: string }} Pagamento
 * @typedef {{ valorCentavos: number, custoCentavos: number,
 *   parcela: { ordem: number, total: number } | null }} ContaDaComissao
 */

/** @param {number} percentual até 2 casas */
const centesimos = (percentual) => BigInt(Math.round(percentual * COMISSAO.CENTESIMOS));

/** @param {bigint} numerador não negativo @param {bigint} denominador */
const arredondar = (numerador, denominador) =>
  (numerador * DOIS + denominador) / (denominador * DOIS);

/** @param {string} forma @param {TaxaDeCartao | undefined} taxas */
function taxaDaForma(forma, taxas) {
  const taxa = { cartao_credito: taxas?.credito, cartao_debito: taxas?.debito }[forma];

  return centesimos(taxa ?? 0);
}

/**
 * A base do percentual somando os pagamentos: o que entrou, menos a taxa do cartão de cada um e
 * a parte do custo que corresponde ao que já foi abatido da conta (desconto conta: quitou, abate
 * o custo todo). Fração exata; nunca negativa.
 *
 * @param {Extract<Calculo, { tipo: 'percentual' }>} calculo
 * @param {ContaDaComissao} conta
 * @param {Pagamento[]} pagamentos
 */
function baseAcumulada({ abaterCusto, taxaCartao }, conta, pagamentos) {
  const valor = BigInt(conta.valorCentavos);
  const liquido = pagamentos.reduce(
    (total, { valorCentavos, forma }) =>
      total + BigInt(valorCentavos) * (INTEIRO - taxaDaForma(forma, taxaCartao)),
    ZERO,
  );
  const custo = abaterCusto ? BigInt(conta.custoCentavos) * abatido(pagamentos) * INTEIRO : ZERO;
  const numerador = liquido * valor - custo;

  return { numerador: numerador > ZERO ? numerador : ZERO, denominador: INTEIRO * valor };
}

/** @param {Pagamento[]} pagamentos */
const abatido = (pagamentos) =>
  pagamentos.reduce(
    (total, { valorCentavos, descontoCentavos }) => total + BigInt(valorCentavos + descontoCentavos),
    ZERO,
  );

/**
 * A comissão devida depois destes pagamentos, em centavos. O arredondamento é um só, no total.
 *
 * @param {Calculo} calculo
 * @param {ContaDaComissao} conta
 * @param {number} parte percentual da pessoa na conta
 * @param {Pagamento[]} pagamentos
 */
function comissaoAcumulada(calculo, conta, parte, pagamentos) {
  if (calculo.tipo === TIPOS_DE_CALCULO.FIXO) {
    // O fixo é da venda inteira: cada parcela leva a sua fatia, dividida como o valor.
    const fatia = conta.parcela
      ? dividirParcelas(calculo.valorCentavos, conta.parcela.total)[conta.parcela.ordem - 1]
      : calculo.valorCentavos;

    return arredondar(
      BigInt(fatia) * abatido(pagamentos) * centesimos(parte),
      BigInt(conta.valorCentavos) * INTEIRO,
    );
  }

  const { numerador, denominador } = baseAcumulada(calculo, conta, pagamentos);

  return arredondar(
    numerador * centesimos(calculo.percentual) * centesimos(parte),
    denominador * INTEIRO * INTEIRO,
  );
}

/**
 * A comissão que uma baixa nova gera: a devida com ela menos a devida só com as anteriores, para
 * os pagamentos em partes somarem o mesmo que um só. Negativa quando o desconto que quita abate
 * custo e derruba a base: é o que as anteriores geraram a mais.
 *
 * @param {{ regra: Pick<RegraDeComissao, 'calculo'>, conta: ContaDaComissao, parte: number,
 *   anteriores: Pagamento[], nova: Pagamento }} entrada
 * @returns {number} centavos
 */
export function comissaoDaBaixa({ regra: { calculo }, conta, parte, anteriores, nova }) {
  return Number(
    comissaoAcumulada(calculo, conta, parte, [...anteriores, nova]) -
      comissaoAcumulada(calculo, conta, parte, anteriores),
  );
}

/**
 * A regra que vale para uma pessoa numa conta: entre as que servem, a mais específica (pessoa >
 * especialidade > convênio > categoria > geral). Sem empate: duas com os mesmos limites não
 * ficam ativas juntas (`mesmosLimites`).
 *
 * @template {{ dados: Pick<RegraDeComissao, 'limites'> }} R
 * @param {R[]} regras
 * @param {Limites} alvo a pessoa, a especialidade dela, o convênio e a categoria da conta
 * @returns {R | null}
 */
export function escolherRegra(regras, alvo) {
  /** Um dígito por limite, na ordem da prioridade: comparar o texto compara a especificidade. */
  const peso = ({ dados: { limites } }) =>
    PRIORIDADE.map((limite) => (limites[limite] ? '1' : '0')).join('');

  return (
    regras
      .filter(({ dados: { limites } }) =>
        PRIORIDADE.every((limite) => !limites[limite] || limites[limite] === alvo[limite]),
      )
      .sort((a, b) => peso(b).localeCompare(peso(a)))[0] ?? null
  );
}

/** @param {Pick<RegraDeComissao, 'limites'>} a @param {Pick<RegraDeComissao, 'limites'>} b */
export const mesmosLimites = (a, b) =>
  PRIORIDADE.every((limite) => (a.limites[limite] ?? null) === (b.limites[limite] ?? null));

/**
 * @param {Vencimento} vencimento
 * @param {string} dia `AAAA-MM-DD`, a data da baixa
 */
export function vencimentoDaComissao({ tipo, dias = 0, dia: diaDoMes = 1 }, dia) {
  const data = emUtc(dia);

  if (tipo === VENCIMENTOS_DA_COMISSAO.DIAS_DEPOIS) {
    data.setUTCDate(data.getUTCDate() + dias);
  }

  if (tipo === VENCIMENTOS_DA_COMISSAO.DIA_DO_MES_SEGUINTE) {
    const ultimoDia = new Date(Date.UTC(data.getUTCFullYear(), data.getUTCMonth() + MESES_ATE_O_FIM_DO_SEGUINTE, 0));

    ultimoDia.setUTCDate(Math.min(diaDoMes, ultimoDia.getUTCDate()));

    return paraDia(ultimoDia);
  }

  return paraDia(data);
}

/** @param {number} valor */
const porcento = (valor) => `${valor.toLocaleString('pt-BR')}%`;

/** @param {number} centavos */
export const reais = (centavos) =>
  (centavos / COMISSAO.CENTESIMOS).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

/** @param {Vencimento} vencimento */
function textoDoVencimento({ tipo, dias, dia }) {
  if (tipo === VENCIMENTOS_DA_COMISSAO.DIAS_DEPOIS) {
    return `${dias} dia(s) depois do pagamento do cliente`;
  }

  return tipo === VENCIMENTOS_DA_COMISSAO.DIA_DO_MES_SEGUINTE
    ? `no dia ${dia} do mês seguinte ao pagamento do cliente`
    : 'no mesmo dia do pagamento do cliente';
}

/** @param {Calculo} calculo */
function textoDoCalculo(calculo) {
  if (calculo.tipo === TIPOS_DE_CALCULO.FIXO) {
    return `${reais(calculo.valorCentavos)} por venda, proporcional ao que o cliente paga`;
  }

  const { percentual, abaterCusto, taxaCartao } = calculo;
  const descontos = [
    abaterCusto && 'o custo informado na conta',
    taxaCartao &&
      `a taxa do cartão (${porcento(taxaCartao.credito)} no crédito e ${porcento(taxaCartao.debito)} no débito)`,
  ].filter(Boolean);

  return `${porcento(percentual)} do que o cliente paga${descontos.length > 0 ? `, depois de descontar ${descontos.join(' e ')}` : ''}`;
}

/**
 * O que a regra diz e um exemplo com números, calculado pela mesma função da baixa real.
 *
 * @param {RegraDeComissao} regra
 * @param {{ nomes?: Record<string, string> }} [contexto] nome de cada id dos limites
 */
export function previaDaComissao({ limites, calculo, vencimento }, { nomes = {} } = {}) {
  /** @param {string | null | undefined} id */
  const nome = (id) => (id ? (nomes[id] ?? id) : null);
  const onde = [
    limites.especialidadeId && `profissionais da especialidade ${nome(limites.especialidadeId)}`,
    limites.categoriaId && `contas da categoria ${nome(limites.categoriaId)}`,
    limites.convenioId && `contas do convênio ${nome(limites.convenioId)}`,
  ].filter(Boolean);
  const texto = [
    `${nome(limites.profissionalId) ?? 'Quem estiver marcado na conta'} recebe ${textoDoCalculo(calculo)}.`,
    onde.length > 0 ? `Vale só para ${onde.join(', ')}.` : 'Vale para todas as contas a receber.',
    `A comissão vence ${textoDoVencimento(vencimento)}. Juros não entram na conta.`,
  ].join(' ');

  const taxas = calculo.tipo === TIPOS_DE_CALCULO.PERCENTUAL ? calculo.taxaCartao : undefined;
  const conta = {
    valorCentavos: COMISSAO.EXEMPLO.VALOR_CENTAVOS,
    custoCentavos:
      calculo.tipo === TIPOS_DE_CALCULO.PERCENTUAL && calculo.abaterCusto
        ? COMISSAO.EXEMPLO.CUSTO_CENTAVOS
        : 0,
    parcela: null,
  };
  const formaNoCartao = taxas?.credito ? 'cartao_credito' : 'cartao_debito';
  const nova = {
    valorCentavos: conta.valorCentavos,
    descontoCentavos: 0,
    forma: taxas ? formaNoCartao : 'pix',
  };
  const base =
    calculo.tipo === TIPOS_DE_CALCULO.PERCENTUAL
      ? baseAcumulada(calculo, conta, [nova])
      : { numerador: BigInt(conta.valorCentavos), denominador: BigInt(1) };

  return {
    texto,
    exemplo: {
      valorCentavos: conta.valorCentavos,
      custoCentavos: conta.custoCentavos,
      forma: nova.forma,
      baseCentavos: Number(arredondar(base.numerador, base.denominador)),
      comissaoCentavos: comissaoDaBaixa({
        regra: { calculo },
        conta,
        parte: COMISSAO.PARTE_INTEIRA,
        anteriores: [],
        nova,
      }),
    },
  };
}
