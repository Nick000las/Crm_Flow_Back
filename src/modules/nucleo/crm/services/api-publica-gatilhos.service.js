/**
 * @file O que o CRM entrega aos gatilhos de etapa (C15 v0, S2-A09) pela API pública: os funis
 * ativos com as etapas ativas (para a tela e para conferir a configuração), as etapas dos
 * negócios abertos de uma pessoa (para a rotina preferida) e se uma etapa "para o bot ao entrar"
 * (lido da chave do C15 na configuração por tenant, pelo core). Só ids, chaves e nomes de funil e
 * etapa: nada de dado pessoal sai daqui.
 * @layer service
 */
import { lerConfiguracao } from '#core/configuracao-tenant/configuracao-tenant.service.js';
import { acharChaveDeConfiguracao } from '#core/configuracao-tenant/registro.js';
import { moduloAtivo } from '#core/tenant/module-access.js';

import { buscarOportunidadesDaPessoa } from '../adapters/crm-oportunidades.repository.js';
import { buscarStatusDoPipeline } from '../adapters/crm-options.repository.js';
import { buscarPipelines } from '../adapters/crm-pipelines.repository.js';
import { CATEGORIAS_STATUS, CHAVE_DOS_GATILHOS_DE_ETAPA, MODULO_CRM } from '../constants.js';
import { idDaPessoaSchema, idDoTenantSchema } from '../schemas/api-publica.schema.js';
import { validar } from './api-publica.service.js';

/**
 * @typedef {{ chave: string, nome: string, categoria: string }} EtapaDoFunil
 * @typedef {{ id: string, nome: string, tipo: string, etapas: EtapaDoFunil[] }} FunilComEtapas
 */

/**
 * C15 v0: os funis ativos do tenant, na ordem configurada, com as etapas ativas de cada um (chave,
 * nome e categoria). Sem o CRM contratado, nenhum. É metadado de configuração (como a lista de
 * funis do quadro): recebe o tenant, como `podeReceberMarketing`, e não lê pessoa nenhuma.
 *
 * @param {string} tenantId
 * @returns {Promise<{ funis: FunilComEtapas[] }>}
 */
export async function listarEtapasDosFunis(tenantId) {
  const tenant = validar(idDoTenantSchema, tenantId);

  if (!(await moduloAtivo(tenant, MODULO_CRM))) {
    return { funis: [] };
  }

  const ativos = (await buscarPipelines(tenant)).filter((funil) => funil.ativo);
  const funis = await Promise.all(
    ativos.map(async (funil) => ({
      id: funil.id,
      nome: funil.nome,
      tipo: funil.tipo,
      etapas: (await buscarStatusDoPipeline(tenant, funil.id))
        .filter((etapa) => etapa.ativo)
        .map((etapa) => ({ chave: etapa.key, nome: etapa.label, categoria: etapa.category })),
    })),
  );

  return { funis };
}

/**
 * C15 v0: onde estão os negócios abertos da pessoa (fora do arquivo e da lixeira), do mais novo
 * para o mais antigo: só o funil e a chave da etapa. Sem o CRM contratado, nenhum.
 *
 * @param {string} tenantId
 * @param {string} pessoaId
 * @returns {Promise<{ oportunidadeId: string, pipelineId: string, etapa: string }[]>}
 */
export async function etapasAbertasDaPessoa(tenantId, pessoaId) {
  const tenant = validar(idDoTenantSchema, tenantId);
  const pessoa = validar(idDaPessoaSchema, pessoaId);

  if (!(await moduloAtivo(tenant, MODULO_CRM))) {
    return [];
  }

  return (await buscarOportunidadesDaPessoa(tenant, pessoa))
    .filter((deal) => deal.status_category === CATEGORIAS_STATUS.ABERTO && !deal.archived_at)
    .map((deal) => ({ oportunidadeId: deal.id, pipelineId: deal.pipeline_id, etapa: deal.status }));
}

/** A chave do C15 existe neste processo? Processo sem módulos registrados (teste de unidade): não. */
function chaveDeclarada() {
  try {
    return Boolean(acharChaveDeConfiguracao(CHAVE_DOS_GATILHOS_DE_ETAPA));
  } catch {
    return false;
  }
}

/**
 * A etapa (chave no funil) "para o bot ao entrar" pela configuração do C15 v0? Lida pelo core,
 * pelo id da chave: o CRM não importa o atendimento. Sem o atendimento registrado (a chave não
 * existe no processo), é `false`; erro de leitura sobe (quem chama decide pelo lado seguro).
 *
 * @param {string} tenantId
 * @param {string} pipelineId
 * @param {string} chave
 * @returns {Promise<boolean>}
 */
export async function etapaParaOBotNaConfiguracao(tenantId, pipelineId, chave) {
  if (!chaveDeclarada()) {
    return false;
  }

  const valor = /** @type {{ etapas?: unknown }} */ (
    await lerConfiguracao(tenantId, CHAVE_DOS_GATILHOS_DE_ETAPA)
  );
  const etapas = Array.isArray(valor?.etapas) ? valor.etapas : [];

  return etapas.some(
    (item) => item?.pipelineId === pipelineId && item?.etapa === chave && item?.pararBot === true,
  );
}
