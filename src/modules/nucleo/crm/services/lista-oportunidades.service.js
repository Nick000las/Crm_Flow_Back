/**
 * @file SERVICE: a lista de oportunidades (S2-012, `GET /crm/oportunidades`).
 */
import { Prisma } from '@prisma/client';

import { erroDeValidacao, erroNaoEncontrado } from '#core/errors/app-error.js';
import { garantirFeature } from '#core/tenant/feature-flags.js';

import {
  contarOportunidadesDaLista,
  listarOportunidadesDaLista,
} from '../adapters/crm-oportunidades-lista.repository.js';
import { buscarPipelines } from '../adapters/crm-pipelines.repository.js';
import { RESPONSAVEL_DO_CARD } from '../adapters/crm-quadro.repository.js';
import {
  CRM_FEATURES,
  LIMITES_DA_GRAVACAO_DA_PONTUACAO,
  MENSAGEM_FAIXA_INVALIDA,
  ORDENS_DA_LISTA,
  SITUACOES_DA_LISTA,
} from '../constants.js';
import { filtroDoQuadroSchema } from '../schemas/quadro-comercial.schema.js';
import { escaparLike } from './lead-filter.service.js';
import { prepararFiltro } from './leads.service.js';
import { oportunidadeParaOPapel } from './oportunidades.service.js';
import { obterSchemaDoPapel } from './permissoes.service.js';
import { configuracaoDaPontuacao, notasDasPessoas } from './pontuacao-conversa.service.js';
import { pipelinesOcultos } from './visibilidade-pipeline.service.js';

/**
 * SERVICE: a lista de oportunidades (S2-012). É a leitura em tabela do mesmo conjunto do quadro
 * comercial: a pessoa, o funil e a etapa de cada oportunidade, com o mesmo filtro de pessoas
 * (busca, responsável) e as mesmas regras de acesso:
 *
 * - funil oculto para o OPERADOR (D4) não entra, e pedi-lo é 404, como se não existisse;
 * - campo que o papel não vê (valor, probabilidade, etapa) some da resposta e não ordena;
 * - arquivadas e lixeira só com `situacao` e a flag `crm.arquivo`; o padrão é só as ativas (P9).
 *
 * @typedef {import('../schemas/lista-oportunidades.schema.js').listarOportunidadesDaListaQuerySchema} Schema
 * @typedef {ReturnType<Schema['parse']>} ConsultaDaLista
 */

const CHAVE_RESPONSAVEL = 'usuarioResponsavelId';

/**
 * @param {string} situacao
 * @returns {Prisma.Sql}
 */
function condicaoDaSituacao(situacao) {
  if (situacao === SITUACOES_DA_LISTA.LIXEIRA) {
    return Prisma.sql`l.deal_excluida_em IS NOT NULL`;
  }

  if (situacao === SITUACOES_DA_LISTA.ARQUIVADAS) {
    return Prisma.sql`l.deal_excluida_em IS NULL AND l.deal_arquivada_em IS NOT NULL`;
  }

  return Prisma.sql`l.deal_excluida_em IS NULL AND l.deal_arquivada_em IS NULL`;
}

/**
 * S2-E06: só as pessoas cuja nota cai na faixa (do `minimo` dela até antes do da próxima). Faixa
 * que o tenant não tem: 400.
 *
 * @param {string | undefined} chave
 * @param {{ chave: string, minimo: number }[]} faixas  crescentes por `minimo`
 * @returns {Prisma.Sql[]}
 */
function condicaoDaFaixa(chave, faixas) {
  if (!chave) {
    return [];
  }

  const indice = faixas.findIndex((faixa) => faixa.chave === chave);

  if (indice < 0) {
    throw erroDeValidacao('faixaPontuacao', MENSAGEM_FAIXA_INVALIDA);
  }

  const minimo = faixas[indice].minimo;
  const maximo =
    indice + 1 < faixas.length
      ? faixas[indice + 1].minimo - 1
      : LIMITES_DA_GRAVACAO_DA_PONTUACAO.NOTA_MAXIMA;

  return [
    Prisma.sql`EXISTS (
      SELECT 1 FROM modulo_crm.lead_pontuacao_conversa pc
      WHERE pc.tenant_id = l.tenant_id AND pc.lead_id = l.id
        AND pc.score BETWEEN ${minimo} AND ${maximo}
    )`,
  ];
}

/**
 * O filtro de pessoas do quadro (situação ativa, responsável da oportunidade) com a busca ou sem.
 *
 * @param {string} tenantId
 * @param {string | undefined} papel
 * @param {{ busca?: string, responsavelId?: string }} filtro
 */
async function condicoesDePessoas(tenantId, papel, { busca, responsavelId }) {
  const { condicoes } = await prepararFiltro(
    tenantId,
    filtroDoQuadroSchema.parse({
      ...(busca && { busca }),
      ...(responsavelId && { [CHAVE_RESPONSAVEL]: responsavelId }),
    }),
    papel,
    { colunaResponsavel: RESPONSAVEL_DO_CARD },
  );

  return condicoes;
}

/**
 * O filtro da tela (o mesmo do quadro). A `busca` dele fica de fora: a da lista, à parte, também
 * procura no título.
 *
 * @param {string} tenantId
 * @param {string | undefined} papel
 * @param {Record<string, unknown> | undefined} filtros
 * @returns {Promise<Prisma.Sql[]>}
 */
async function condicoesDaTela(tenantId, papel, filtros) {
  if (!filtros) {
    return [];
  }

  const { categoriaDaEtapa, ...daTabela } = filtroDoQuadroSchema.parse(filtros);

  delete daTabela.busca;

  const { condicoes } = await prepararFiltro(tenantId, daTabela, papel, {
    colunaResponsavel: RESPONSAVEL_DO_CARD,
  });

  return categoriaDaEtapa
    ? [...condicoes, Prisma.sql`l.status_category = ANY(${categoriaDaEtapa}::text[])`]
    : condicoes;
}

/**
 * @param {string} tenantId
 * @param {string | undefined} papel
 * @param {ConsultaDaLista} consulta
 * @param {{ chave: string, minimo: number }[]} faixas  da pontuação da conversa (S2-E06)
 * @returns {Promise<Prisma.Sql[]>}
 */
async function condicoesDaLista(tenantId, papel, consulta, faixas) {
  const { busca, responsavelId, pipelineId, etapa, categoria, situacao, faixaPontuacao } = consulta;
  const semBusca = await condicoesDePessoas(tenantId, papel, { responsavelId });
  let daPessoa = semBusca;

  if (busca) {
    // Pessoa (nome, contato, identificador) ou título da oportunidade: a busca da pessoa já
    // respeita o que o papel vê, então só o título entra por fora dela.
    const comBusca = await condicoesDePessoas(tenantId, papel, { busca, responsavelId });
    const padrao = `%${escaparLike(busca)}%`;

    daPessoa = [
      Prisma.sql`((${Prisma.join(comBusca, ' AND ')}) OR (${Prisma.join(semBusca, ' AND ')} AND l.deal_titulo ILIKE ${padrao}))`,
    ];
  }

  const ocultos = await pipelinesOcultos(tenantId, papel);

  return [
    Prisma.sql`l.tenant_id = ${tenantId}::uuid`,
    condicaoDaSituacao(situacao),
    ...(ocultos.length > 0 ? [Prisma.sql`l.pipeline_id <> ALL(${ocultos}::uuid[])`] : []),
    ...(pipelineId ? [Prisma.sql`l.pipeline_id = ${pipelineId}::uuid`] : []),
    ...(etapa ? [Prisma.sql`l.status = ${etapa}`] : []),
    ...(categoria ? [Prisma.sql`l.status_category = ${categoria}`] : []),
    ...condicaoDaFaixa(faixaPontuacao, faixas),
    ...daPessoa,
    ...(await condicoesDaTela(tenantId, papel, consulta.filtros)),
  ];
}

/**
 * Quem não vê o campo não ordena por ele: a ordem revelaria o valor.
 *
 * @param {{ campos: { chave: string }[] }} schema
 * @param {{ ordem: string, direcao: string }} consulta
 */
function ordemDaLista(schema, { ordem, direcao }) {
  const definicao = ORDENS_DA_LISTA[ordem];

  if (definicao.campo && !schema.campos.some((item) => item.chave === definicao.campo)) {
    throw erroDeValidacao('ordem', 'Este campo não está disponível para ordenar');
  }

  return { ...definicao, direcao };
}

/** @param {Record<string, any>} linha @param {{ campos: any[] }} schema */
function itemDaLista(linha, schema) {
  const oportunidade = oportunidadeParaOPapel(linha, schema);

  return {
    ...oportunidade,
    pessoaNome: linha.pessoa_nome,
    funilNome: linha.pipeline_nome,
    // A etapa é o status: sem o campo, o nome dela também fica fora.
    ...('status' in oportunidade && { etapaNome: linha.etapa_nome ?? null }),
    ultimaInteracaoEm: linha.ultima_interacao_em ?? null,
    excluidaEm: linha.deleted_at ?? null,
  };
}

/**
 * @param {string} tenantId
 * @param {ConsultaDaLista} consulta
 * @param {{ papel?: string }} [acesso]
 * @returns {Promise<{ itens: Record<string, any>[], total: number, pagina: number, tamanho: number }>}
 */
export async function listarOportunidades(tenantId, consulta, { papel } = {}) {
  const { pipelineId, situacao, pagina, tamanho } = consulta;

  if (situacao !== SITUACOES_DA_LISTA.ATIVAS) {
    await garantirFeature(tenantId, CRM_FEATURES.ARQUIVO);
  }

  if (pipelineId) {
    const [pipelines, ocultos] = await Promise.all([
      buscarPipelines(tenantId),
      pipelinesOcultos(tenantId, papel),
    ]);

    if (!pipelines.some((item) => item.id === pipelineId) || ocultos.includes(pipelineId)) {
      throw erroNaoEncontrado('Funil não encontrado');
    }
  }

  const schema = await obterSchemaDoPapel(tenantId, papel);
  const ordem = ordemDaLista(schema, consulta);
  const { ativo, faixas } = await configuracaoDaPontuacao(tenantId);
  const condicoes = await condicoesDaLista(tenantId, papel, consulta, ativo ? faixas : []);
  const [linhas, total] = await Promise.all([
    listarOportunidadesDaLista(tenantId, {
      condicoes,
      ordem,
      limite: tamanho,
      deslocamento: (pagina - 1) * tamanho,
    }),
    contarOportunidadesDaLista(tenantId, condicoes),
  ]);

  const notas = ativo
    ? await notasDasPessoas(
        tenantId,
        linhas.map((linha) => linha.lead_id),
        papel,
        faixas,
      )
    : {};

  return {
    itens: linhas.map((linha) => ({
      ...itemDaLista(linha, schema),
      // S2-E06: a nota da pessoa pela conversa (só informação).
      pontuacao: notas[linha.lead_id] ?? null,
    })),
    total,
    pagina,
    tamanho,
  };
}
