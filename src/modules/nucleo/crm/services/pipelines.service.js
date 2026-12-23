/**
 * @file SERVICE: pipelines comerciais (M2.5). Todo tenant nasce com Vendas (padrão) e
 * Pós-venda. O dono pode renomear ou desativar, e o reconcile não recria: o Pós-venda conta
 * como existente se houver qualquer pipeline `service`.
 */
import { lerConfiguracao } from '#core/configuracao-tenant/configuracao-tenant.service.js';
import { erroDeConflito, erroDeValidacao, erroNaoEncontrado } from '#core/errors/app-error.js';
import { slugify } from '#shared/text/slugify.js';

import { contarOportunidadesPorEtapa } from '../adapters/crm-oportunidades.repository.js';
import { buscarStatusDoPipeline, inserirOpcoes } from '../adapters/crm-options.repository.js';
import {
  buscarPipelines,
  contarOportunidadesPorPipeline,
  excluirPipeline as excluirPipelineRepository,
  inserirCopiaDePipeline,
  inserirPipelineDeAtendimento,
  inserirPipelineDentroDoLimite,
  inserirPipelinePadrao,
  salvarPipeline,
} from '../adapters/crm-pipelines.repository.js';
import { buscarUsuarioAtivoDoTenant } from '../adapters/usuarios.repository.js';
import {
  CATEGORIAS_STATUS,
  CHAVES_CONFIG_CRM,
  MENSAGENS_ENTRADA,
  PIPELINES,
  PROBABILIDADE_PADRAO,
  REGRAS_DONO_ATENDIMENTO,
  STATUS_DE_VENDAS_NOVO,
  STATUS_DO_ATENDIMENTO,
  TIPOS_LISTA,
  TIPOS_MODELO_FUNIL,
  TIPOS_PIPELINE,
} from '../constants.js';
import { desligarEntrada, ligarEntrada } from './entrada-funil.service.js';
import {
  atualizarOpcao,
  chaveUnica,
  criarOpcao,
  excluirOpcao,
  reordenarLista,
} from './listas.service.js';
import { pipelinesOcultos } from './visibilidade-pipeline.service.js';

/**
 * SERVICE: pipelines comerciais (M2.5). Todo tenant nasce com Vendas (padrão)
 * e Pós-venda (tipo `service`). O dono pode renomear ou desativar, e o reconcile não recria:
 * o Pós-venda conta como existente se houver qualquer pipeline `service`.
 */

/**
 * @param {string} tenantId
 * @param {number} proximaPosicao
 */
async function criarAtendimento(tenantId, proximaPosicao) {
  const pipeline = await inserirPipelineDeAtendimento(tenantId, {
    nome: PIPELINES.NOME_ATENDIMENTO,
    tipo: TIPOS_PIPELINE.ATENDIMENTO,
    position: proximaPosicao,
    statusInicial: STATUS_DO_ATENDIMENTO[0].key,
    regraDoDono: PIPELINES.DONO_DO_ATENDIMENTO,
  });

  await inserirOpcoes(
    tenantId,
    TIPOS_LISTA.STATUS,
    STATUS_DO_ATENDIMENTO.map((opcao, indice) => ({ ...opcao, position: indice })),
    pipeline.id,
  );
}

/**
 * Passo do reconcile, antes das listas: os status de Vendas pertencem ao
 * pipeline padrão. Idempotente.
 *
 * @param {string} tenantId
 * @returns {Promise<{ criados: number }>}
 */
export async function reconciliarPipelines(tenantId) {
  const antes = await buscarPipelines(tenantId);

  await inserirPipelinePadrao(tenantId, {
    nome: PIPELINES.NOME_VENDAS,
    tipo: TIPOS_PIPELINE.VENDAS,
  });

  const temAtendimento = antes.some((pipeline) => pipeline.tipo === TIPOS_PIPELINE.ATENDIMENTO);

  if (!temAtendimento) {
    await criarAtendimento(tenantId, (await buscarPipelines(tenantId)).length);
  }

  return { criados: (await buscarPipelines(tenantId)).length - antes.length };
}

/**
 * @param {import('../adapters/crm-pipelines.repository.js').Pipeline} pipeline
 */
function formatarPipeline(pipeline) {
  const {
    automacao_ativa: ativa,
    automacao_origem_id: origemId,
    automacao_status_inicial: statusInicial,
    automacao_regra_dono: regraDoDono,
    automacao_dono_id: donoId,
    visivel_operador: visivelOperador,
    entrada_ativa: entradaAtiva,
    entrada_key: entradaKey,
    ...dados
  } = pipeline;

  return {
    ...dados,
    visivelOperador,
    entrada: { ativa: entradaAtiva, key: entradaKey },
    automacao: { ativa, origemId, statusInicial, regraDoDono, donoId },
  };
}

/**
 * Configurações → Pipelines: cada pipeline com os status, os usos e a automação. `usos` conta
 * só as oportunidades ativas da etapa (as que o "Mover negócios para…" alcança);
 * `usosForaDoQuadro`, as arquivadas e na lixeira, que ainda impedem excluir a etapa.
 *
 * @param {string} tenantId
 * @param {{ papel?: string }} [acesso]  pipeline oculto para o papel não aparece (D4)
 */
export async function listarPipelines(tenantId, { papel } = {}) {
  const [pipelines, oportunidades, ocultos] = await Promise.all([
    buscarPipelines(tenantId),
    contarOportunidadesPorPipeline(tenantId),
    pipelinesOcultos(tenantId, papel),
  ]);
  const visiveis = pipelines.filter((pipeline) => !ocultos.includes(pipeline.id));

  return Promise.all(
    visiveis.map(async (pipeline) => {
      const [status, usos] = await Promise.all([
        buscarStatusDoPipeline(tenantId, pipeline.id),
        contarOportunidadesPorEtapa(tenantId, pipeline.id),
      ]);

      return {
        ...formatarPipeline(pipeline),
        oportunidades: oportunidades.get(pipeline.id) ?? 0,
        status: status.map((opcao) => ({
          ...opcao,
          staleDays: opcao.staleDays ?? null,
          usos: usos.get(opcao.key)?.ativas ?? 0,
          usosForaDoQuadro: usos.get(opcao.key)?.foraDoQuadro ?? 0,
        })),
      };
    }),
  );
}

const TIPO_DO_MODELO = Object.freeze({
  [TIPOS_MODELO_FUNIL.VENDAS]: TIPOS_PIPELINE.VENDAS,
  [TIPOS_MODELO_FUNIL.ATENDIMENTO]: TIPOS_PIPELINE.ATENDIMENTO,
});

const CHAVE_DE_ETAPA_PADRAO = 'etapa';
const SEGUNDA_COPIA = 2;

/**
 * @typedef {import('../constants.js').MODELOS_FUNIL_PADRAO[number]} ModeloDeFunil
 */

/** @param {string} tenantId @returns {Promise<ModeloDeFunil[]>} */
async function lerModelos(tenantId) {
  return /** @type {ModeloDeFunil[]} */ (
    await lerConfiguracao(tenantId, CHAVES_CONFIG_CRM.MODELOS_FUNIL)
  );
}

/** @param {string} tenantId @returns {Promise<number>} */
async function lerLimite(tenantId) {
  return /** @type {number} */ (await lerConfiguracao(tenantId, CHAVES_CONFIG_CRM.LIMITE_FUNIS));
}

/**
 * Modelos de funil do tenant e o limite de funis (S2-008, S2-017), para o diálogo "Novo funil".
 * `usados` conta todos os funis, desativados inclusive: é a mesma conta do limite.
 *
 * @param {string} tenantId
 */
export async function listarModelosDeFunil(tenantId) {
  const [limite, modelos, pipelines] = await Promise.all([
    lerLimite(tenantId),
    lerModelos(tenantId),
    buscarPipelines(tenantId),
  ]);

  return {
    limite,
    usados: pipelines.length,
    modelos: modelos.map(({ id, nome, efeito, tipo, etapas }) => ({
      id,
      nome,
      efeito,
      tipo,
      etapas: etapas.map(({ nome: etapa, cor, categoria, probabilidade, diasParaEsfriar }) => ({
        nome: etapa,
        cor,
        categoria,
        probabilidade,
        diasParaEsfriar,
      })),
    })),
  };
}

/**
 * Etapas do modelo como status do funil novo, na ordem do modelo. A chave vem do nome (slug) e
 * nunca repete uma chave já usada em qualquer funil do tenant: regra de campo obrigatório e
 * probabilidade por chave são do tenant, e uma chave repetida herdaria a regra de outro funil.
 * Ganho sempre 100 e perdido 0; só etapa aberta esfria.
 *
 * @param {ModeloDeFunil} modelo
 * @param {Set<string>} chavesEmUso
 * @returns {import('../adapters/crm-pipelines.repository.js').StatusInicial[]}
 */
export function montarStatusDoModelo(modelo, chavesEmUso) {
  const usadas = new Set(chavesEmUso);

  return modelo.etapas.map((etapa) => {
    const key = chaveUnica(slugify(etapa.nome) || CHAVE_DE_ETAPA_PADRAO, usadas);
    const aberta = etapa.categoria === CATEGORIAS_STATUS.ABERTO;

    usadas.add(key);

    return {
      key,
      label: etapa.nome,
      color: etapa.cor,
      category: etapa.categoria,
      staleDays: aberta ? etapa.diasParaEsfriar : null,
      probabilidadePadrao: aberta
        ? etapa.probabilidade
        : PROBABILIDADE_PADRAO.FIXA[etapa.categoria],
    };
  });
}

/**
 * @param {string} tenantId
 * @param {string} modeloId
 */
async function acharModelo(tenantId, modeloId) {
  const modelos = await lerModelos(tenantId);
  const modelo = modelos.find((item) => item.id === modeloId);

  if (!modelo) {
    const existentes = modelos.map((item) => item.id).join(', ');

    throw erroDeValidacao(
      'modeloId',
      `Modelo de funil "${modeloId}" não existe. Modelos disponíveis: ${existentes}`,
    );
  }

  return modelo;
}

/**
 * Nasce com uma lista inicial de status: a do modelo escolhido (`modeloId`) ou, pela rota
 * antiga, a do `tipo`. Pipeline de atendimento nasce com a automação desligada: o dono escolhe
 * de qual venda ele vem. O limite vem da configuração do tenant (`crm.funis.limite`).
 *
 * @param {string} tenantId
 * @param {{ nome: string, tipo?: string, modeloId?: string }} dados
 */
export async function criarPipeline(tenantId, dados) {
  const modelo = dados.modeloId ? await acharModelo(tenantId, dados.modeloId) : null;
  const limite = await lerLimite(tenantId);
  const tipo = modelo ? TIPO_DO_MODELO[modelo.tipo] : dados.tipo;
  const status = modelo
    ? (chavesEmUso) => montarStatusDoModelo(modelo, chavesEmUso)
    : statusDoTipo(tipo);

  const criado = await inserirPipelineDentroDoLimite(
    tenantId,
    { nome: dados.nome, tipo },
    limite,
    status,
  );

  if (!criado) {
    throw erroDeValidacao(
      'pipeline',
      `O limite desta empresa é de ${limite} funis, contando os desativados. O plano permite mudar esse limite: peça ao suporte para ampliar`,
    );
  }

  return formatarPipeline(criado);
}

/**
 * "X (cópia)", e "X (cópia 2)"... se já existir: o nome do funil duplicado nunca repete outro.
 *
 * @param {string} nome
 * @param {Set<string>} nomesEmUso
 */
export function nomeDaCopia(nome, nomesEmUso) {
  const base = `${nome} (cópia)`;

  if (!nomesEmUso.has(base)) {
    return base;
  }

  let numero = SEGUNDA_COPIA;

  while (nomesEmUso.has(`${nome} (cópia ${numero})`)) {
    numero += 1;
  }

  return `${nome} (cópia ${numero})`;
}

/**
 * O que o funil duplicado leva: as etapas ativas (nome, cor, categoria, probabilidade, dias,
 * ordem), a visibilidade para o operador e a automação. Não leva regras de campo nem layout do
 * cartão: são do tenant e valem por chave de etapa. As chaves de etapa nunca repetem as de outro
 * funil do tenant (mesma regra do funil novo por modelo). A automação de Pós-venda vem com os
 * mesmos ajustes, mas desligada: ligada, a venda ganha criaria dois cards (um em cada funil).
 *
 * @param {Parameters<Parameters<typeof inserirCopiaDePipeline>[3]>[0]} contexto
 * @returns {import('../adapters/crm-pipelines.repository.js').CopiaDePipeline}
 */
export function montarCopiaDoPipeline({ origem, etapas, chavesEmUso, nomesEmUso }) {
  const usadas = new Set(chavesEmUso);
  const chaveNova = new Map();
  const ativas = etapas.filter((etapa) => etapa.ativo);

  for (const etapa of ativas) {
    const key = chaveUnica(slugify(etapa.label) || CHAVE_DE_ETAPA_PADRAO, usadas);

    usadas.add(key);
    chaveNova.set(etapa.key, key);
  }

  const inicial = chaveNova.get(origem.automacao_status_inicial) ?? null;
  const automacao = formatarPipeline(origem).automacao;

  return {
    nome: nomeDaCopia(origem.nome, nomesEmUso),
    visivelOperador: origem.visivel_operador,
    entradaKey: origem.entrada_ativa ? (chaveNova.get(origem.entrada_key) ?? null) : null,
    etapas: ativas.map((etapa) => ({
      key: chaveNova.get(etapa.key),
      label: etapa.label,
      color: etapa.color,
      category: etapa.category,
      staleDays: etapa.staleDays ?? null,
      probabilidadePadrao: etapa.probabilidadePadrao ?? null,
    })),
    automacao: {
      ativa: false,
      origemId: automacao.origemId,
      statusInicial: inicial,
      regraDoDono: automacao.regraDoDono,
      donoId: automacao.donoId,
    },
  };
}

/**
 * Duplica um funil (S2-018): mesmo limite e mesma trava em corrida de `criarPipeline`. A cópia
 * nasce ativa, com o nome "X (cópia)".
 *
 * @param {string} tenantId
 * @param {string} id
 */
export async function duplicarPipeline(tenantId, id) {
  const limite = await lerLimite(tenantId);
  const resultado = await inserirCopiaDePipeline(tenantId, id, limite, montarCopiaDoPipeline);

  if (resultado.erro === 'nao_encontrado') {
    throw erroNaoEncontrado('Funil não encontrado');
  }

  if (resultado.erro === 'limite') {
    throw erroDeValidacao(
      'pipeline',
      `O limite desta empresa é de ${limite} funis, contando os desativados. O plano permite mudar esse limite: peça ao suporte para ampliar`,
    );
  }

  return formatarPipeline(resultado.pipeline);
}

/** @param {string | undefined} tipo */
function statusDoTipo(tipo) {
  return tipo === TIPOS_PIPELINE.ATENDIMENTO ? STATUS_DO_ATENDIMENTO : STATUS_DE_VENDAS_NOVO;
}

/**
 * @param {string} tenantId
 * @param {string} id
 */
async function pipelineExistente(tenantId, id) {
  const pipelines = await buscarPipelines(tenantId);
  const pipeline = pipelines.find((item) => item.id === id);

  if (!pipeline) {
    throw erroNaoEncontrado('Funil não encontrado');
  }

  return { pipeline, pipelines };
}

/**
 * Dois funis de Pós-venda ativos e ligados para a mesma origem criariam dois cards a cada venda
 * ganha. Só confere quando a automação ou o `ativo` mudam: configuração antiga não trava edições
 * que não a tocam.
 *
 * @param {string} id
 * @param {import('../adapters/crm-pipelines.repository.js').Pipeline[]} pipelines
 * @param {string | null} origemId
 */
function garantirOrigemSemConcorrente(id, pipelines, origemId) {
  const origem = pipelines.find((item) => item.id === origemId);
  const concorrente = pipelines.find(
    (item) =>
      item.id !== id &&
      item.ativo &&
      item.automacao_ativa &&
      item.automacao_origem_id === origem.id,
  );

  if (concorrente) {
    throw erroDeValidacao(
      'automacao.origemId',
      `O funil "${concorrente.nome}" já cria um negócio ao ganhar "${origem.nome}": com os dois ligados, cada venda ganha criaria dois negócios. Desligue a automação de "${concorrente.nome}" ou escolha outro funil de origem`,
    );
  }
}

/**
 * A automação ligada precisa conseguir criar o card: venda ativa de origem,
 * status aberto ativo neste pipeline e, com usuário fixo, um usuário ativo.
 *
 * @param {string} tenantId
 * @param {string} id
 * @param {import('../adapters/crm-pipelines.repository.js').Pipeline[]} pipelines
 * @param {{ origemId: string | null, statusInicial: string | null, regraDoDono: string, donoId: string | null }} automacao
 */
async function validarAutomacao(tenantId, id, pipelines, automacao) {
  const origem = pipelines.find((item) => item.id === automacao.origemId);

  if (!origem || !origem.ativo || origem.tipo !== TIPOS_PIPELINE.VENDAS) {
    throw erroDeValidacao('automacao.origemId', 'Escolha um funil de vendas ativo');
  }

  const status = await buscarStatusDoPipeline(tenantId, id);
  const inicial = status.find((opcao) => opcao.key === automacao.statusInicial);

  if (!inicial || !inicial.ativo || inicial.category !== CATEGORIAS_STATUS.ABERTO) {
    throw erroDeValidacao('automacao.statusInicial', 'Escolha uma etapa aberta deste funil');
  }

  if (automacao.regraDoDono !== REGRAS_DONO_ATENDIMENTO.USUARIO) {
    return;
  }

  if (!automacao.donoId || !(await buscarUsuarioAtivoDoTenant(tenantId, automacao.donoId))) {
    throw erroDeValidacao('automacao.donoId', 'Escolha um usuário ativo desta conta');
  }
}

/**
 * Parcial: omitido mantém. Desativar não mexe nas oportunidades que já estão no
 * pipeline; só impede criar novas.
 *
 * @param {string} tenantId
 * @param {string} id
 * @param {{
 *   nome?: string, ativo?: boolean, visivelOperador?: boolean, entradaAtiva?: boolean,
 *   automacao?: { ativa?: boolean, origemId?: string | null, statusInicial?: string | null, regraDoDono?: string, donoId?: string | null },
 * }} mudancas
 * @param {{ usuarioId?: string, papel?: string }} [ator]  quem edita: desligar a Entrada move os
 *   negócios dela como esse usuário
 */
export async function atualizarPipeline(
  tenantId,
  id,
  { nome, ativo, visivelOperador, entradaAtiva, automacao = {} },
  ator = {},
) {
  const { pipeline, pipelines } = await pipelineExistente(tenantId, id);

  if (pipeline.padrao && ativo === false) {
    throw erroDeConflito('ativo', 'O funil padrão não pode ser desativado');
  }

  if (pipeline.tipo !== TIPOS_PIPELINE.ATENDIMENTO && Object.keys(automacao).length > 0) {
    throw erroDeValidacao('automacao', 'Só funil de atendimento tem automação');
  }

  const atual = formatarPipeline(pipeline).automacao;
  const final = { ...atual, ...automacao };

  if (final.ativa) {
    await validarAutomacao(tenantId, id, pipelines, final);

    if ((Object.keys(automacao).length > 0 || ativo === true) && (ativo ?? pipeline.ativo)) {
      garantirOrigemSemConcorrente(id, pipelines, final.origemId);
    }
  }

  if (entradaAtiva !== undefined && entradaAtiva !== pipeline.entrada_ativa) {
    await (entradaAtiva
      ? ligarEntrada(tenantId, pipeline)
      : desligarEntrada(tenantId, pipeline, ator));
  }

  const salvo = await salvarPipeline(tenantId, id, {
    nome: nome ?? pipeline.nome,
    ativo: ativo ?? pipeline.ativo,
    visivelOperador: visivelOperador ?? pipeline.visivel_operador,
    automacaoAtiva: final.ativa,
    origemId: final.origemId,
    statusInicial: final.statusInicial,
    regraDoDono: final.regraDoDono,
    donoId: final.regraDoDono === REGRAS_DONO_ATENDIMENTO.USUARIO ? final.donoId : null,
  });

  if (!salvo) {
    throw erroNaoEncontrado('Funil não encontrado');
  }

  return formatarPipeline(salvo);
}

/** Por que um pipeline não pode ser apagado. */
const BLOQUEIOS_DE_EXCLUSAO = Object.freeze({
  padrao: 'O funil padrão não pode ser excluído',
  em_uso: 'Este funil tem negócios: desative em vez de excluir',
  origem: 'Outro funil nasce deste: mude a automação dele antes',
});

/**
 * @param {string} tenantId
 * @param {string} id
 * @returns {Promise<{ removido: true }>}
 */
export async function excluirPipeline(tenantId, id) {
  const resultado = await excluirPipelineRepository(tenantId, id);

  if (resultado === 'nao_encontrado') {
    throw erroNaoEncontrado('Funil não encontrado');
  }

  if (resultado !== 'removido') {
    throw erroDeConflito('pipeline', BLOQUEIOS_DE_EXCLUSAO[resultado]);
  }

  return { removido: true };
}

/**
 * A etapa Entrada é do funil: liga e desliga por `entradaAtiva`, nunca desativada, excluída ou
 * com outra categoria pelos caminhos de etapa (renomear, cor e dias continuam livres).
 *
 * @param {string} tenantId
 * @param {import('../adapters/crm-pipelines.repository.js').Pipeline} pipeline
 * @param {string} opcaoId
 */
async function garantirQueNaoEhEntrada(tenantId, pipeline, opcaoId) {
  if (!pipeline.entrada_key) {
    return;
  }

  const etapas = await buscarStatusDoPipeline(tenantId, pipeline.id);

  if (etapas.some((etapa) => etapa.id === opcaoId && etapa.key === pipeline.entrada_key)) {
    throw erroDeConflito('entrada', MENSAGENS_ENTRADA.ETAPA_FIXA);
  }
}

/**
 * Status de um pipeline: as mesmas regras da lista de Configurações, com o
 * escopo do pipeline.
 *
 * @param {string} tenantId
 * @param {string} pipelineId
 * @param {Parameters<typeof criarOpcao>[2]} dados
 */
export async function criarStatus(tenantId, pipelineId, dados) {
  await pipelineExistente(tenantId, pipelineId);

  return criarOpcao(tenantId, TIPOS_LISTA.STATUS, dados, { pipelineId });
}

/**
 * @param {string} tenantId
 * @param {string} pipelineId
 * @param {string} opcaoId
 * @param {Parameters<typeof atualizarOpcao>[3]} mudancas
 */
export async function atualizarStatus(tenantId, pipelineId, opcaoId, mudancas) {
  const { pipeline } = await pipelineExistente(tenantId, pipelineId);

  if (mudancas.ativo !== undefined || mudancas.category !== undefined) {
    await garantirQueNaoEhEntrada(tenantId, pipeline, opcaoId);
  }

  return atualizarOpcao(tenantId, TIPOS_LISTA.STATUS, opcaoId, mudancas, { pipelineId });
}

/**
 * @param {string} tenantId
 * @param {string} pipelineId
 * @param {string[]} ids
 */
export async function reordenarStatus(tenantId, pipelineId, ids) {
  const { pipeline } = await pipelineExistente(tenantId, pipelineId);
  const entrada = pipeline.entrada_key
    ? (await buscarStatusDoPipeline(tenantId, pipelineId)).find(
        (etapa) => etapa.key === pipeline.entrada_key,
      )
    : undefined;
  // A Entrada (ligada ou guardada) é sempre a primeira, e o editor não a manda: entra na frente.
  const ordem = entrada
    ? [entrada.id, ...ids.filter((idDaEtapa) => idDaEtapa !== entrada.id)]
    : ids;

  return reordenarLista(tenantId, TIPOS_LISTA.STATUS, ordem, { pipelineId });
}

/**
 * @param {string} tenantId
 * @param {string} pipelineId
 * @param {string} opcaoId
 */
export async function excluirStatus(tenantId, pipelineId, opcaoId) {
  const { pipeline } = await pipelineExistente(tenantId, pipelineId);

  await garantirQueNaoEhEntrada(tenantId, pipeline, opcaoId);

  return excluirOpcao(tenantId, TIPOS_LISTA.STATUS, opcaoId, { pipelineId });
}

/** @type {import('./reconcile.service.js').PassoReconciliacao[]} */
export const PASSOS_PIPELINES = Object.freeze([
  { nome: 'pipelines-padrao', executar: reconciliarPipelines },
]);
