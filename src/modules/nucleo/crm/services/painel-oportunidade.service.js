/**
 * @file SERVICE: o painel do negócio (S2-013, `GET /crm/oportunidades/:id`).
 */
import { erroNaoEncontrado } from '#core/errors/app-error.js';
import { featureAtiva } from '#core/tenant/feature-flags.js';

import { listarAtividadesDoLead } from '../adapters/crm-activities.repository.js';
import { buscarOportunidadeDoPainel } from '../adapters/crm-oportunidades-lista.repository.js';
import { CRM_FEATURES } from '../constants.js';
import { listarHistorico } from './historico.service.js';
import { buscarLeadFormatado } from './leads.service.js';
import { oportunidadeParaOPapel } from './oportunidades.service.js';
import { obterSchemaDoPapel } from './permissoes.service.js';
import { pipelinesOcultos } from './visibilidade-pipeline.service.js';

/**
 * SERVICE: o painel do negócio (S2-013). O que a tela abre ao clicar no card: a oportunidade no
 * formato da ficha (`oportunidadeParaOPapel`, campo oculto some) com `pessoaNome`, `funilNome` e
 * `etapaNome` (a etapa é o status: sem o campo, o nome dela também sai), mais:
 *
 * - `pessoa`: a pessoa no formato de `GET /crm/leads/:id` (a mesma que a ficha edita);
 * - `proximaTarefa`: a atividade em aberto mais próxima da pessoa, ou `null`. Atividade não é
 *   ligada a uma oportunidade, então é sempre a da pessoa;
 * - `historico`: `{ vinculado, itens }` com as últimas entradas. `vinculado: true` são só os
 *   eventos ligados a esta oportunidade; sem nenhum, `vinculado: false` e são os da pessoa.
 *
 * Tarefa e histórico dependem da flag `crm.atividades` (como as rotas deles): sem ela vêm
 * `null` e vazio. Funil oculto para o papel, outro tenant, lixeira e id inexistente são 404.
 */

const ENTRADAS_DO_HISTORICO = 5;

/**
 * @param {string} tenantId
 * @param {string} leadId
 * @returns {Promise<Record<string, any> | null>}
 */
async function proximaTarefaDaPessoa(tenantId, leadId) {
  const atividades = (await listarAtividadesDoLead(tenantId, leadId)) ?? [];
  const aberta = atividades.find((atividade) => atividade.concluida_em === null);

  if (!aberta) {
    return null;
  }

  return {
    id: aberta.id,
    tipo: aberta.tipo,
    titulo: aberta.titulo,
    agendadaPara: aberta.agendada_para,
    autor: aberta.autor_id ? { id: aberta.autor_id, nome: aberta.autor_nome } : null,
  };
}

/**
 * @param {string} tenantId
 * @param {string} leadId
 * @param {string} oportunidadeId
 * @param {string | undefined} papel
 */
async function ultimasEntradas(tenantId, leadId, oportunidadeId, papel) {
  const consulta = { pagina: 1, tamanho: ENTRADAS_DO_HISTORICO };
  const vinculado = await listarHistorico(
    tenantId,
    leadId,
    { ...consulta, oportunidadeId },
    { papel },
  );

  if (vinculado.total > 0) {
    return { vinculado: true, itens: vinculado.itens };
  }

  const daPessoa = await listarHistorico(tenantId, leadId, consulta, { papel });

  return { vinculado: false, itens: daPessoa.itens };
}

/**
 * @param {string} tenantId
 * @param {string} id
 * @param {{ papel?: string }} [acesso]
 */
export async function buscarPainelDaOportunidade(tenantId, id, { papel } = {}) {
  const linha = await buscarOportunidadeDoPainel(tenantId, id);
  const ocultos = await pipelinesOcultos(tenantId, papel);

  if (!linha || ocultos.includes(linha.pipeline_id)) {
    throw erroNaoEncontrado('Oportunidade não encontrada');
  }

  const [schema, pessoa, comAtividades] = await Promise.all([
    obterSchemaDoPapel(tenantId, papel),
    buscarLeadFormatado(tenantId, linha.lead_id, { papel }),
    featureAtiva(tenantId, CRM_FEATURES.ATIVIDADES),
  ]);
  const oportunidade = oportunidadeParaOPapel(linha, schema);
  const [proximaTarefa, historico] = comAtividades
    ? await Promise.all([
        proximaTarefaDaPessoa(tenantId, linha.lead_id),
        ultimasEntradas(tenantId, linha.lead_id, id, papel),
      ])
    : [null, { vinculado: false, itens: [] }];

  return {
    oportunidade: {
      ...oportunidade,
      pessoaNome: linha.pessoa_nome,
      funilNome: linha.pipeline_nome,
      ...('status' in oportunidade && { etapaNome: linha.etapa_nome ?? null }),
      ultimaInteracaoEm: linha.ultima_interacao_em ?? null,
    },
    pessoa,
    proximaTarefa,
    historico,
  };
}
