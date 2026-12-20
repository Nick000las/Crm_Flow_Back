/**
 * @file O que todo caso de uso do financeiro usa: "hoje" no fuso do tenant e as pessoas do CRM
 * (validação do vínculo e título para a tela), pelo provedor de entidade `pessoa`.
 */
import { erroDeValidacao } from '#core/errors/app-error.js';
import { provedorDaEntidade } from '#core/quadros/registro.js';
import { fusoDoTenant } from '#core/tenant/fuso.js';
import { diaCivilNoFuso } from '#shared/validators/index.js';

import { MENSAGENS } from '../constants.js';

/**
 * @typedef {{ tenantId: string, userId: string, role: string }} Contexto
 */

/**
 * @param {string} tenantId
 * @param {Date} [agora]
 * @returns {Promise<string>} `AAAA-MM-DD`
 */
export async function hojeNoTenant(tenantId, agora = new Date()) {
  return diaCivilNoFuso(agora, await fusoDoTenant(tenantId));
}

function provedorDePessoa() {
  const provedor = provedorDaEntidade('pessoa');

  if (!provedor) {
    throw new Error('Provedor de entidade "pessoa" não registrado: o financeiro exige o CRM.');
  }

  return provedor;
}

/**
 * Título e id atual (mesclagem) de cada pessoa visível. Quem falta (anonimizada, apagada) não
 * volta no mapa.
 *
 * @param {Contexto} ctx
 * @param {string[]} ids
 * @returns {Promise<Map<string, { id: string, titulo: string }>>}
 */
export async function descreverPessoas(ctx, ids) {
  const unicos = [...new Set(ids.filter(Boolean))];

  if (unicos.length === 0) {
    return new Map();
  }

  const descritas = await provedorDePessoa().descrever(ctx, unicos);

  return new Map(
    descritas.map((pessoa) => [pessoa.id, { id: pessoa.idAtual ?? pessoa.id, titulo: pessoa.titulo }]),
  );
}

/**
 * O id atual da pessoa para gravar no lançamento; `null` apaga o vínculo. Pessoa que não existe
 * (ou que o usuário não vê) é 400 no campo `pessoaId`.
 *
 * @param {Contexto} ctx
 * @param {string | null | undefined} pessoaId
 * @returns {Promise<string | null | undefined>}
 */
export async function pessoaParaGravar(ctx, pessoaId) {
  if (!pessoaId) {
    return pessoaId;
  }

  const pessoa = (await descreverPessoas(ctx, [pessoaId])).get(pessoaId);

  if (!pessoa) {
    throw erroDeValidacao('pessoaId', MENSAGENS.PESSOA_INVALIDA);
  }

  return pessoa.id;
}

/**
 * Para o job: o id atual de cada pessoa, sem usuário (mesclada → principal; anonimizada ou
 * apagada → `null`; quem não voltar fica como está).
 *
 * @param {string} tenantId
 * @param {string[]} ids
 * @returns {Promise<Record<string, string | null>>}
 */
export function resolverPessoas(tenantId, ids) {
  return provedorDePessoa().resolverVinculos(tenantId, ids);
}
