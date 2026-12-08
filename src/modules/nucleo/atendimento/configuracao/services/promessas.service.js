/**
 * @file Regra das promessas proibidas do dono (S1-C07, SEG-04): lê a lista com o padrão e os
 * termos ainda escritos nas instruções, grava a lista própria e invalida o contexto C11.
 * @layer service
 */
import { erroDeValidacao } from '#core/errors/app-error.js';
import {
  LIMITES_DAS_PROMESSAS_DO_DONO,
  PROMESSAS_PROIBIDAS_PADRAO,
} from '#modules/nucleo/atendimento/bot/regras/constants.js';
import { normalizar, promessasDoDono } from '#modules/nucleo/atendimento/bot/regras/promessas.js';
import { invalidarContextoDoNegocio } from '#modules/nucleo/atendimento/conhecimento/contexto.publico.js';

import { lerInstrucoes } from '../adapters/instrucoes.repository.js';
import {
  lerPromessasProibidas,
  substituirPromessasProibidas,
} from '../adapters/promessas.repository.js';

/**
 * `GET`: a lista própria do dono, a padrão (só leitura) e os termos lidos das instruções
 * ("Não prometa: ..."), que continuam valendo somados à lista.
 *
 * @param {string} tenantId
 */
export async function obterPromessas(tenantId) {
  const [promessas, instrucoes] = await Promise.all([
    lerPromessasProibidas(tenantId),
    lerInstrucoes(tenantId),
  ]);

  return {
    promessas,
    padrao: PROMESSAS_PROIBIDAS_PADRAO.map(({ codigo, descricao }) => ({ codigo, descricao })),
    dasInstrucoes: promessasDoDono(instrucoes),
    limites: {
      itens: LIMITES_DAS_PROMESSAS_DO_DONO.TERMOS,
      caracteresMin: LIMITES_DAS_PROMESSAS_DO_DONO.CARACTERES_MIN,
      caracteresMax: LIMITES_DAS_PROMESSAS_DO_DONO.CARACTERES_MAX,
    },
  };
}

/**
 * Repetido sem diferenciar maiúscula e acento ("Frete grátis" e "frete gratis"): 400 no campo.
 *
 * @param {string[]} promessas  já aparadas pelo schema
 */
function garantirSemRepetidas(promessas) {
  const vistas = new Set();

  for (const promessa of promessas) {
    const chave = normalizar(promessa);

    if (vistas.has(chave)) {
      throw erroDeValidacao('promessas', `"${promessa}" está repetida.`);
    }

    vistas.add(chave);
  }
}

/**
 * `PUT`: substitui a lista inteira (vazia apaga). Só o DONO (o controller confere o papel). Depois
 * do commit, o contexto do C11 é invalidado: a próxima resposta do bot já usa a lista nova.
 *
 * @param {string} tenantId
 * @param {{ promessas: string[], usuarioId: string }} dados
 */
export async function definirPromessas(tenantId, dados) {
  garantirSemRepetidas(dados.promessas);

  await substituirPromessasProibidas(tenantId, dados);
  await invalidarContextoDoNegocio(tenantId);

  return obterPromessas(tenantId);
}
