/**
 * @file Variáveis do CRM nos templates (S1-F03, C10), em funções puras: `{{nome}}` do editor vira a
 * posição da Meta (`{{1}}`) com o mapa para o campo, e o valor do campo vira texto no envio.
 */
import {
  LIMITES_DO_TEMPLATE,
  TIPOS_DE_CAMPO_DA_VARIAVEL,
  VALOR_DA_VARIAVEL_MAX,
} from './constants.js';

/**
 * @typedef {{ chave: string, rotulo: string, tipo: string,
 *   opcoes?: { valor: string, rotulo: string }[] }} CampoDoCrm
 * @typedef {{ posicao?: number, exemplo?: string, campo?: string | null }} VariavelPedida
 * @typedef {{ campo: string, mensagem: string }} Problema
 */

const MARCADOR = /\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g;
const SO_NUMERO = /^\d+$/;
const QUEBRAS = /[\r\n\t]+/g;
const ESPACOS_SEGUIDOS = / {2,}/g;
const CHAVES = /\{\{|\}\}/g;
const DIA_ISO = /^(\d{4})-(\d{2})-(\d{2})/;

/**
 * Uma linha, sem tabulação nem espaços em sequência (regras da Meta), sem `{{`, cortada.
 *
 * @param {unknown} valor
 * @param {number} [maximo]
 */
export function limparTexto(valor, maximo = VALOR_DA_VARIAVEL_MAX) {
  return String(valor ?? '')
    .replace(QUEBRAS, ' ')
    .replace(CHAVES, '')
    .replace(ESPACOS_SEGUIDOS, ' ')
    .trim()
    .slice(0, maximo)
    .trim();
}

/** @param {string} corpo */
export function temVariavelNomeada(corpo) {
  return [...corpo.matchAll(MARCADOR)].some(([, nome]) => !SO_NUMERO.test(nome));
}

/** @param {CampoDoCrm[]} campos */
export function camposQueViramTexto(campos) {
  return campos.filter((campo) => TIPOS_DE_CAMPO_DA_VARIAVEL.includes(campo.tipo));
}

/**
 * Renumera o corpo pela ordem em que as variáveis aparecem. `{{nome}}` vira posição ligada ao campo
 * `nome`; `{{2}}` mantém o campo e o exemplo que já tinha na posição 2. O mesmo campo repetido usa a
 * mesma posição.
 *
 * @param {string} corpo
 * @param {VariavelPedida[]} variaveis
 */
function renumerar(corpo, variaveis) {
  const porPosicao = new Map(variaveis.filter((v) => v.posicao).map((v) => [v.posicao, v]));
  const porCampo = new Map(variaveis.filter((v) => v.campo).map((v) => [v.campo, v]));
  /** @type {Map<string, { posicao: number, exemplo: string, campo: string | null }>} */
  const novas = new Map();

  const texto = corpo.replace(MARCADOR, (_, nome) => {
    const numerica = SO_NUMERO.test(nome);
    const dada = numerica ? porPosicao.get(Number(nome)) : porCampo.get(nome);
    const campo = numerica ? (dada?.campo ?? null) : nome;
    const chave = campo ? `campo:${campo}` : `posicao:${nome}`;
    let variavel = novas.get(chave);

    if (!variavel) {
      variavel = { posicao: novas.size + 1, exemplo: dada?.exemplo ?? '', campo };
      novas.set(chave, variavel);
    }

    return `{{${variavel.posicao}}}`;
  });

  return { corpo: texto, variaveis: [...novas.values()] };
}

/**
 * Corpo e variáveis como vão para o banco. Campo ligado a uma variável tem de estar entre os
 * `campos` (os que o BOT lê); o exemplo dele, quando não vem, é o rótulo do campo (nunca dado de
 * cliente).
 *
 * @param {{ corpo: string, variaveis: VariavelPedida[], campos: CampoDoCrm[] }} pedido
 * @returns {{ corpo: string, variaveis: VariavelPedida[], problemas: Problema[] }}
 */
export function resolverVariaveis({ corpo, variaveis, campos }) {
  const resolvido = temVariavelNomeada(corpo) ? renumerar(corpo, variaveis) : { corpo, variaveis };
  const porChave = new Map(camposQueViramTexto(campos).map((campo) => [campo.chave, campo]));
  /** @type {Problema[]} */
  const problemas = [];

  const finais = resolvido.variaveis.map((variavel) => {
    if (!variavel.posicao) {
      problemas.push({
        campo: 'variaveis',
        mensagem: 'Há variável sem posição e que não está no texto.',
      });
    }

    if (!variavel.campo) {
      return { posicao: variavel.posicao, exemplo: variavel.exemplo ?? '' };
    }

    const campo = porChave.get(variavel.campo);

    if (!campo) {
      problemas.push({
        campo: 'variaveis',
        mensagem: `O campo "${variavel.campo}" não está liberado para o assistente.`,
      });
    }

    const exemplo = variavel.exemplo?.trim()
      ? variavel.exemplo
      : limparTexto(campo?.rotulo, LIMITES_DO_TEMPLATE.EXEMPLO_MAX);

    return { posicao: variavel.posicao, exemplo, campo: variavel.campo };
  });

  return { corpo: resolvido.corpo, variaveis: finais, problemas };
}

/** @param {unknown} valor */
function dataEmPortugues(valor) {
  const iso = valor instanceof Date ? valor.toISOString() : String(valor);
  const [, ano, mes, dia] = DIA_ISO.exec(iso) ?? [];

  return ano ? `${dia}/${mes}/${ano}` : '';
}

/** @type {Record<string, (valor: any, rotuloDe: (v: string) => string) => string>} */
const FORMATOS = Object.freeze({
  data: dataEmPortugues,
  booleano: (valor) => (valor ? 'Sim' : 'Não'),
  numero: (valor) => Number(valor).toLocaleString('pt-BR'),
  monetario: (valor) =>
    Number(valor).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }),
  selecao: (valor, rotuloDe) => rotuloDe(valor),
  selecao_multipla: (valor, rotuloDe) =>
    (Array.isArray(valor) ? valor : [valor]).map(rotuloDe).join(', '),
});

/**
 * Valor do campo do CRM como texto da variável. Vazio (ou tipo que não vira texto): `''`.
 *
 * @param {CampoDoCrm | undefined} campo
 * @param {unknown} valor
 */
export function valorEmTexto(campo, valor) {
  if (!campo || !TIPOS_DE_CAMPO_DA_VARIAVEL.includes(campo.tipo)) {
    return '';
  }

  if (valor === null || valor === undefined || valor === '') {
    return '';
  }

  const rotulos = new Map((campo.opcoes ?? []).map((opcao) => [opcao.valor, opcao.rotulo]));
  const formatar = FORMATOS[campo.tipo];

  return limparTexto(formatar ? formatar(valor, (v) => rotulos.get(v) ?? v) : valor);
}
