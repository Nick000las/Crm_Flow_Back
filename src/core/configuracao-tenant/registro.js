/**
 * @file Registro das chaves de configuração por tenant (S2-A18): cada módulo declara as suas em
 * `Module.configuracoes`; aqui o contrato de cada chave é conferido ao subir (`assertModule`) e
 * a definição é achada pelo id. Não lê nem grava valor: isso é do service.
 */
import { modulosRegistrados } from '#core/registry/modules.js';

import { CONFIGURACAO_TENANT, LISTA_SEGMENTOS, SEGMENTOS } from './constants.js';

/**
 * Contrato de uma chave de configuração. O id é estável e prefixado pela
 * `key` do módulo dono (`crm.funis.modelos`): é o que fica no banco.
 *
 * - `esquema`: Zod do valor na versão atual (`versaoEsquema`).
 * - `padroes`: valor de fábrica por segmento; `generico` é obrigatório.
 * - `migrar(valor, deVersao)`: leva um valor gravado numa versão anterior do
 *   esquema para a atual. Obrigatória a partir da versão 2.
 *
 * @typedef {object} ChaveDeConfiguracao
 * @property {string} id
 * @property {string} descricao
 * @property {import('zod').ZodTypeAny} esquema
 * @property {number} versaoEsquema
 * @property {{ generico: unknown } & Partial<Record<string, unknown>>} padroes
 * @property {(valor: unknown, deVersao: number) => unknown} [migrar]
 */

/**
 * Confere as chaves declaradas por um módulo. Erro aqui é de programação:
 * quebra no boot, nunca numa requisição.
 *
 * @param {string} chaveDoModulo
 * @param {unknown} chaves
 */
export function assertChavesDeConfiguracao(chaveDoModulo, chaves) {
  if (chaves === undefined) {
    return;
  }

  if (!Array.isArray(chaves)) {
    throw new Error(`Módulo "${chaveDoModulo}" inválido: \`configuracoes\` deve ser um array.`);
  }

  const vistos = new Set();

  for (const chave of chaves) {
    assertChave(chaveDoModulo, chave);

    if (vistos.has(chave.id)) {
      throw new Error(`Módulo "${chaveDoModulo}" inválido: configuração "${chave.id}" repetida.`);
    }

    vistos.add(chave.id);
  }
}

/**
 * @param {string} chaveDoModulo
 * @param {any} chave
 */
function assertChave(chaveDoModulo, chave) {
  const prefixo = `${chaveDoModulo}.`;
  const id = chave?.id;
  const erro = (/** @type {string} */ motivo) =>
    new Error(`Módulo "${chaveDoModulo}" inválido: configuração "${id}" ${motivo}.`);

  if (
    typeof id !== 'string' ||
    !id.startsWith(prefixo) ||
    id.length > CONFIGURACAO_TENANT.MAX_CHAVE ||
    !CONFIGURACAO_TENANT.PADRAO_CHAVE.test(id)
  ) {
    throw erro(`deve começar com "${prefixo}" e usar só minúsculas, números, "_" e "."`);
  }

  if (typeof chave.descricao !== 'string' || chave.descricao.length === 0) {
    throw erro('exige `descricao`');
  }

  if (typeof chave.esquema?.safeParse !== 'function') {
    throw erro('exige `esquema` (Zod)');
  }

  if (!Number.isInteger(chave.versaoEsquema) || chave.versaoEsquema < 1) {
    throw erro('exige `versaoEsquema` inteira a partir de 1');
  }

  if (chave.versaoEsquema > 1 && typeof chave.migrar !== 'function') {
    throw erro('exige `migrar(valor, deVersao)` a partir da versão 2 do esquema');
  }

  assertPadroes(chave, erro);
}

/**
 * @param {any} chave
 * @param {(motivo: string) => Error} erro
 */
function assertPadroes(chave, erro) {
  const padroes = chave.padroes;

  if (!padroes || typeof padroes !== 'object' || !(SEGMENTOS.GENERICO in padroes)) {
    throw erro('exige `padroes.generico`');
  }

  for (const [segmento, valor] of Object.entries(padroes)) {
    if (!LISTA_SEGMENTOS.includes(segmento)) {
      throw erro(`tem padrão para o segmento desconhecido "${segmento}"`);
    }

    if (!chave.esquema.safeParse(valor).success) {
      throw erro(`tem padrão do segmento "${segmento}" que não passa no próprio esquema`);
    }
  }
}

/**
 * Todas as chaves dos módulos registrados, na ordem do registro.
 *
 * @returns {ChaveDeConfiguracao[]}
 */
export function listarChavesDeConfiguracao() {
  return modulosRegistrados().flatMap((modulo) => modulo.configuracoes ?? []);
}

/**
 * A definição pelo id, com o módulo dono; `null` se nenhum módulo declara.
 *
 * @param {string} id
 * @returns {{ modulo: string, definicao: ChaveDeConfiguracao } | null}
 */
export function acharChaveDeConfiguracao(id) {
  for (const modulo of modulosRegistrados()) {
    const definicao = modulo.configuracoes?.find((chave) => chave.id === id);

    if (definicao) {
      return { modulo: modulo.key, definicao };
    }
  }

  return null;
}
