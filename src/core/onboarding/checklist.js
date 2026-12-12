/**
 * @file Checklist de onboarding (M3 da sprint de negócio): registro dos itens e cálculo puro do
 * score. Sem I/O: os estados chegam prontos de `onboarding.js`.
 */
import { ESTADO_ITEM, ITENS, SCORE_MAXIMO } from './constants.js';

/**
 * O registro dos itens, validado e congelado ao carregar.
 *
 * @type {readonly Readonly<import('./constants.js').ItemOnboarding>[]}
 */
export const ITENS_ONBOARDING = congelarRegistro(ITENS);

/**
 * Registro malformado falha ao carregar, como `#core/registry/modules.js`.
 *
 * @param {readonly import('./constants.js').ItemOnboarding[]} itens
 */
function congelarRegistro(itens) {
  const soma = itens.reduce((total, item) => total + item.peso, 0);

  if (soma !== SCORE_MAXIMO || new Set(itens.map((item) => item.chave)).size !== itens.length) {
    throw new Error('Onboarding: os pesos precisam fechar 100 e as chaves ser únicas.');
  }

  return Object.freeze(itens.map((item) => Object.freeze({ ...item })));
}

/**
 * Peso efetivo inteiro de cada item que se aplica: o peso dos que não se
 * aplicam vai para os outros na mesma proporção, e o maior resto (empate:
 * ordem do registro) leva o que falta para a soma ser exatamente 100.
 *
 * @param {readonly import('./constants.js').ItemOnboarding[]} aplicaveis
 * @returns {Map<string, number>}
 */
function distribuirPesos(aplicaveis) {
  const total = aplicaveis.reduce((soma, item) => soma + item.peso, 0);
  const partes = aplicaveis.map((item, ordem) => {
    const exato = (item.peso * SCORE_MAXIMO) / total;

    return { chave: item.chave, ordem, inteiro: Math.floor(exato), resto: exato % 1 };
  });
  const faltam = SCORE_MAXIMO - partes.reduce((soma, parte) => soma + parte.inteiro, 0);
  const premiados = new Set(
    [...partes]
      .sort((a, b) => b.resto - a.resto || a.ordem - b.ordem)
      .slice(0, faltam)
      .map((parte) => parte.chave),
  );

  return new Map(
    partes.map((parte) => [parte.chave, parte.inteiro + (premiados.has(parte.chave) ? 1 : 0)]),
  );
}

/**
 * Monta o guia a partir do estado de cada item. O score é a soma dos pesos
 * efetivos dos itens feitos: chega a 100 só com tudo o que se aplica feito.
 * Obrigatório que não se aplica não segura a dispensa.
 *
 * @param {Record<string, string>} estados  estado por `chave`, um para cada item
 */
export function montarChecklist(estados) {
  const estadosValidos = new Set(Object.values(ESTADO_ITEM));

  for (const { chave } of ITENS_ONBOARDING) {
    if (!estadosValidos.has(estados[chave])) {
      throw new Error(`Onboarding: estado inválido para "${chave}": ${estados[chave]}`);
    }
  }

  const aplicaveis = ITENS_ONBOARDING.filter(
    (item) => estados[item.chave] !== ESTADO_ITEM.NAO_SE_APLICA,
  );
  const pesos = distribuirPesos(aplicaveis);
  const itens = ITENS_ONBOARDING.map((item) => ({
    ...item,
    pesoEfetivo: pesos.get(item.chave) ?? 0,
    estado: estados[item.chave],
  }));
  const obrigatoriosPendentes = itens
    .filter((item) => item.obrigatorio && item.estado === ESTADO_ITEM.PENDENTE)
    .map((item) => item.chave);

  return {
    itens,
    score: itens
      .filter((item) => item.estado === ESTADO_ITEM.FEITO)
      .reduce((soma, item) => soma + item.pesoEfetivo, 0),
    obrigatoriosFeitos: obrigatoriosPendentes.length === 0,
    obrigatoriosPendentes,
  };
}
