/**
 * @file Job do financeiro (M7.1), no `worker:crm`: cria as próximas ocorrências das recorrências,
 * apaga de vez a lixeira depois de 30 dias e troca a pessoa mesclada no CRM pela atual.
 */
import { excluirPorIds } from '#core/armazenamento/armazenamento.js';
import { fusoOuPadrao } from '#core/tenant/fuso.js';
import {
  listarTenantsAtivosDoModulo,
  listarTenantsDoModulo,
} from '#core/tenant/module-access.js';
import { diaCivilNoFuso } from '#shared/validators/index.js';

import * as repositorio from '../adapters/lancamentos.repository.js';
import { LIMITES, MODULO_FINANCEIRO } from '../constants.js';
import { ocorrenciasAGerar } from './calculo.js';
import { resolverPessoas } from './contexto.js';
import { importarPagamentosDeClientes } from './plataforma.service.js';

const DIA_MS = 86_400_000;

/** @param {unknown} erro */
const mensagemDoErro = (erro) => (erro instanceof Error ? erro.message : String(erro));

/**
 * Recorrências do tenant: cada série fica com as 12 próximas ocorrências. Idempotente (a ordem já
 * criada fica), então rodar de novo ou em duas instâncias não duplica.
 *
 * @param {string} tenantId
 * @param {string} hoje
 */
async function completarRecorrencias(tenantId, hoje) {
  let geradas = 0;

  for (const serie of await repositorio.listarRecorrenciasAtivas(tenantId, hoje)) {
    const ocorrencias = ocorrenciasAGerar(serie, {
      ultimaOrdem: serie.ultimaOrdem,
      futuras: serie.futuras,
      hoje,
    });

    if (ocorrencias.length > 0) {
      geradas += await repositorio.gerarOcorrencias(tenantId, serie.id, serie, ocorrencias);
    }
  }

  return geradas;
}

/**
 * Pessoa mesclada → a principal; anonimizada ou apagada de vez → sem vínculo.
 *
 * @param {string} tenantId
 */
async function atualizarPessoas(tenantId) {
  const ids = await repositorio.listarPessoasVinculadas(tenantId);

  if (ids.length === 0) {
    return 0;
  }

  const atuais = await resolverPessoas(tenantId, ids);
  const trocas = ids
    .filter((id) => id in atuais && atuais[id] !== id)
    .map((id) => ({ de: id, para: atuais[id] }));

  return trocas.length > 0 ? repositorio.trocarPessoas(tenantId, trocas) : 0;
}

/**
 * Uma rodada do job. A purga vale para todo tenant que já teve o módulo (é prazo de retenção,
 * como a lixeira do CRM); recorrências e vínculos, só para os ativos. Um tenant que falha não
 * para os outros. `tenantIds` restringe a rodada (testes).
 *
 * @param {Date} [agora]
 * @param {{ tenantIds?: string[], clientes?: string[] }} [opcoes] `clientes`: restringe os
 *   pagamentos importados para a plataforma (testes)
 * @returns {Promise<{
 *   tenants: number, geradas: number, apagados: number, pessoas: number, pagamentos: number,
 *   falhas: { tenantId: string, erro: string }[],
 * }>}
 */
export async function executarManutencao(agora = new Date(), { tenantIds, clientes } = {}) {
  const dentro = (/** @type {string} */ tenantId) => !tenantIds || tenantIds.includes(tenantId);
  const limiteDaLixeira = new Date(agora.getTime() - LIMITES.DIAS_NA_LIXEIRA * DIA_MS);
  const paraPurgar = (await listarTenantsDoModulo(MODULO_FINANCEIRO)).filter(dentro);
  const ativos = (await listarTenantsAtivosDoModulo(MODULO_FINANCEIRO)).filter((tenant) =>
    dentro(tenant.tenantId),
  );
  const relatorio = {
    tenants: ativos.length,
    geradas: 0,
    apagados: 0,
    pessoas: 0,
    pagamentos: 0,
    falhas: [],
  };

  for (const tenantId of paraPurgar) {
    try {
      const { apagados, arquivos } = await repositorio.purgarLixeira(tenantId, limiteDaLixeira);

      relatorio.apagados += apagados;

      // Os lançamentos já foram apagados: se o armazenamento falhar, os ids vão no relatório
      // (que o worker registra), para os arquivos não ficarem sem rastro.
      if (arquivos.length > 0) {
        await excluirPorIds({ tenantId, ids: arquivos }).catch((erro) => {
          relatorio.falhas.push({
            tenantId,
            erro: `${mensagemDoErro(erro)} (comprovantes: ${arquivos.join(', ')})`,
          });
        });
      }
    } catch (erro) {
      relatorio.falhas.push({ tenantId, erro: mensagemDoErro(erro) });
    }
  }

  for (const { tenantId, fusoHorario } of ativos) {
    try {
      const fuso = fusoOuPadrao(fusoHorario);

      relatorio.geradas += await completarRecorrencias(tenantId, diaCivilNoFuso(agora, fuso));
      relatorio.pessoas += await atualizarPessoas(tenantId);
      relatorio.pagamentos += await importarPagamentosDeClientes(tenantId, { clientes });
    } catch (erro) {
      relatorio.falhas.push({ tenantId, erro: mensagemDoErro(erro) });
    }
  }

  return relatorio;
}
