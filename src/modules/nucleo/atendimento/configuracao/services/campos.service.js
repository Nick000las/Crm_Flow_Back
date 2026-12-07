/**
 * @file Regra dos campos que o bot coleta (CFG-05): só aceita campo liberado ao Assistente no
 * CRM, grava e invalida o cache do contexto C11.
 */
import { erroDeValidacao } from '#core/errors/app-error.js';
import {
  invalidarContextoDoNegocio,
  lerCamposLiberadosAoBot,
} from '#modules/nucleo/atendimento/conhecimento/contexto.publico.js';

import { lerCamposMarcados, substituirCamposMarcados } from '../adapters/campos.repository.js';
import { LIMITES_DOS_CAMPOS } from '../constants.js';

/**
 * A tela: **só** os campos liberados ao Assistente, cada um com o que o dono marcou. Campo
 * marcado que deixou de ser liberado não aparece (e sai na próxima gravação).
 *
 * @param {string} tenantId
 */
export async function obterCamposDoBot(tenantId) {
  const [liberados, marcados] = await Promise.all([
    lerCamposLiberadosAoBot(tenantId),
    lerCamposMarcados(tenantId),
  ]);
  const marcado = new Map(marcados.map((campo) => [campo.chave, campo.obrigatorio]));

  return {
    motivo: liberados.motivo,
    podeGravar: liberados.podeGravar,
    limite: LIMITES_DOS_CAMPOS.MAXIMO,
    campos: liberados.campos.map(({ chave, rotulo, tipo, sensivel }) => ({
      chave,
      rotulo,
      tipo,
      sensivel,
      coletar: marcado.has(chave),
      obrigatorio: marcado.get(chave) ?? false,
    })),
  };
}

/**
 * Substitui a lista. Chave fora dos liberados: 400 em `campos`, nada é gravado. Lista vazia é
 * aceita (o bot deixa de coletar), mesmo com o CRM fora.
 *
 * @param {string} tenantId
 * @param {{ campos: { chave: string, obrigatorio: boolean }[], usuarioId: string }} dados
 */
export async function definirCamposDoBot(tenantId, dados) {
  if (dados.campos.length > 0) {
    const { campos } = await lerCamposLiberadosAoBot(tenantId);
    const liberados = new Set(campos.map((campo) => campo.chave));

    if (dados.campos.some((campo) => !liberados.has(campo.chave))) {
      throw erroDeValidacao(
        'campos',
        'Há campo que não está liberado ao Assistente. Atualize a página e tente de novo.',
      );
    }
  }

  await substituirCamposMarcados(tenantId, dados);
  await invalidarContextoDoNegocio(tenantId);

  return obterCamposDoBot(tenantId);
}
