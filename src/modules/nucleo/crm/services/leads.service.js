/**
 * @file SERVICE: lógica de negócio pura. Nunca importa Fastify.
 */
import { AppError, erroDeValidacao, erroNaoEncontrado } from '#core/errors/app-error.js';
import { featureAtiva, garantirFeature } from '#core/tenant/feature-flags.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';
import { formatarTelefoneBR } from '#shared/formatters/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { buscarLeadPorId, buscarLeadsComFiltro } from '../adapters/leads.repository.js';
import {
  buscarUsuarioAtivoDoTenant,
  listarUsuariosAtivosDoTenant,
} from '../adapters/usuarios.repository.js';
import {
  ACESSOS_CAMPO,
  CAMADA,
  CAMPO_DAS_DATAS_DO_CICLO,
  CAMPOS_DUPLICIDADE,
  CAMPOS_SISTEMA,
  COLUNAS_DAS_DATAS_DO_CICLO,
  CRM_FEATURES,
  ORIGENS_REGISTRO,
  SITUACOES_LEAD,
  TIPOS_CAMPO,
  TIPOS_LISTA,
} from '../constants.js';
import { agendarEnriquecimento } from './cnpj.service.js';
import {
  carregarContextoDistribuicao,
  detalhesDaAtribuicao,
  distribuir,
  notificarAtribuicao,
} from './distribuicao.service.js';
import {
  camposDeDuplicidadeAlterados,
  encontrarDuplicados,
  garantirSemDuplicados,
} from './duplicidade.service.js';
import { etapaDeNascimentoDoFunilPadrao } from './entrada-funil.service.js';
import {
  camposDoContexto,
  camposParaFiltro,
  customFieldsParaApi,
  customFieldsParaArmazenamento,
  exigidoNaCriacao,
} from './field-schema.service.js';
import { fusoDoTenant } from './forecast.service.js';
import { diffDoLead } from './historico.service.js';
import { identificadorDaBusca } from './layout.service.js';
import {
  CHAVES_DAS_DATAS_DO_CICLO,
  CHAVES_DO_FILTRO_DO_CICLO,
  dataDaPurga,
  erroDeFiltro,
  montarCondicoes,
} from './lead-filter.service.js';
import { basePadraoDoTenant, comDadosLgpdNaCriacao, erroDoLeadNaoEditado } from './lgpd.service.js';
import { categoriaDoStatus, gravarTagsNovas, resolverOpcoesDoLead } from './listas.service.js';
import {
  atualizarLeadComOportunidade,
  criarLeadComOportunidade,
  garantirRegrasDaPessoaNova,
} from './oportunidades.service.js';
import {
  contatoNaBusca,
  garantirEscritaPermitida,
  identificadorVisivel,
  obterSchemaDoPapel,
} from './permissoes.service.js';
import {
  comPrimeiroNomeNaCriacao,
  comPrimeiroNomeNaEdicao,
  precisaDoLeadAtual,
} from './primeiro-nome.service.js';
import { validarRegras } from './regras-campos.service.js';
import { leadParaApi, regrasAplicaveis } from './regras-lead.service.js';
import {
  garantirScoreNaoEditado,
  limitesDaFaixa,
  recalcularScoreDosLeads,
} from './score.service.js';
import {
  normalizarTelefone,
  normalizarValorDoTipo,
  valorAusente,
  valorValidoParaTipo,
} from './tipos-campo.service.js';
import { pipelinesOcultos } from './visibilidade-pipeline.service.js';

export { leadParaApi, regrasAplicaveis };

/**
 * Campos com regra própria de obrigatoriedade: `nome` é checado à parte e
 * `email`/`telefone` seguem "pelo menos um dos dois".
 */
const CHAVES_OBRIGATORIEDADE_PROPRIA = new Set(['nome', 'email', 'telefone']);

const CHAVE_VALOR = 'valor';

/** CPF/CNPJ/CEP nativos (Camada 2), por chave da API — ver `comDocumentosNormalizados`. */
const TIPOS_DOCUMENTO = new Set([TIPOS_CAMPO.CPF, TIPOS_CAMPO.CNPJ, TIPOS_CAMPO.CEP]);
const DOCUMENTOS_NATIVOS = Object.freeze(
  Object.fromEntries(
    CAMPOS_SISTEMA.filter((campo) => TIPOS_DOCUMENTO.has(campo.tipo)).map((campo) => [
      campo.systemKey,
      { tipo: campo.tipo, label: campo.label },
    ]),
  ),
);

/**
 * SERVICE: lógica de negócio pura. Nunca importa Fastify.
 * @typedef {import('../types/index.js').Lead} Lead
 * @typedef {import('../types/index.js').CriarLeadInput} CriarLeadInput
 * @typedef {import('../types/index.js').AtualizarLeadInput} AtualizarLeadInput
 * @typedef {import('../types/index.js').FieldVisibility} FieldVisibility
 * @typedef {import('../types/index.js').FieldDefinition} FieldDefinition
 */

/**
 * @param {string} tenantId
 * @param {string} leadId
 * @param {{ papel?: string }} [acesso]  papel de quem lê (M13: campo oculto não sai)
 * @returns {Promise<Lead>}
 */
export async function buscarLeadFormatado(tenantId, leadId, { papel } = {}) {
  const [lead, schema] = await Promise.all([
    Promise.all([relogioDaInatividade(tenantId), pipelinesOcultos(tenantId, papel)]).then(
      ([inatividade, ocultos]) => buscarLeadPorId(tenantId, leadId, { inatividade, ocultos }),
    ),
    obterSchemaDoPapel(tenantId, papel),
  ]);

  if (!lead) {
    throw leadNaoEncontrado();
  }

  return formatarLead(lead, schema);
}

/**
 * @param {string} tenantId
 * @param {CriarLeadInput} input
 * @param {string} [usuarioId] quem está criando — vira o responsável
 *   quando `input.usuarioResponsavelId` não vem (com a distribuição
 *   automática do M12 ligada, quem decide são as regras). Criador BOT (C2) não
 *   vira responsável: sem distribuição, a pessoa nasce sem responsável
 * @param {{
 *   papel?: string,
 *   oportunidade?: { pipelineId: string, status: string },
 *   origem?: string,
 *   semPermissaoPorCampo?: readonly string[],
 *   semObrigatoriedade?: boolean,
 * }} [acesso]
 *   papel de quem cria (M13: campo que ele não edita no payload → 403; obrigatório
 *   que ele não edita não é exigido); `oportunidade`: criar pelo quadro, onde a
 *   pessoa nasce só naquele pipeline e coluna, com as regras daquela opção;
 *   `origem`: a origem do registro (`ORIGENS_REGISTRO`, padrão `manual`);
 *   `semPermissaoPorCampo`: chaves que entram sem conferir a permissão por campo
 *   (a criação pelo canal, C3: telefone e nome só com a ação `pessoa.criar`);
 *   `semObrigatoriedade`: não exige obrigatório de criação nem regra do M8 (a
 *   criação pelo canal: a conversa nunca fica sem pessoa por isso, C3)
 * @returns {Promise<{ id: string }>}
 */
export async function registrarNovoLead(tenantId, entrada, usuarioId, acesso = {}) {
  const {
    papel,
    oportunidade,
    origem = ORIGENS_REGISTRO.MANUAL,
    semPermissaoPorCampo = [],
    semObrigatoriedade = false,
  } = acesso;
  const { ignorarDuplicados, ...semFlagDeDuplicidade } = entrada;
  const schema = await obterSchemaDoPapel(tenantId, papel);

  // Antes do primeiro nome derivado: só o que o usuário mandou conta.
  garantirEscritaPermitida(
    schema,
    Object.fromEntries(
      Object.entries(semFlagDeDuplicidade).filter(
        ([chave]) => !semPermissaoPorCampo.includes(chave),
      ),
    ),
  );

  // M14: com a pontuação ligada, o Lead score é calculado.
  await garantirScoreNaoEditado(tenantId, semFlagDeDuplicidade);

  // M15: base legal padrão (antes do obrigatório), origem e datas carimbadas.
  const input = comDadosLgpdNaCriacao(
    comPrimeiroNomeNaCriacao(comContatoNormalizado(semFlagDeDuplicidade)),
    origem,
    { basePadrao: await basePadraoDoTenant(tenantId) },
  );

  if (input.nome.trim().length === 0) {
    throw erroDeValidacao('nome', 'Nome do lead não pode ser vazio', 'Informe o nome do lead');
  }

  validarEmailOuTelefone(input);

  const { definicoes } = schema;

  validarCustomFields(definicoes, input.customFields);
  await validarUsuariosDosCampos(tenantId, definicoes, input.customFields);

  // Criação exige todo campo obrigatório (nativo ou personalizado) do
  // formulário de criação — edição não (ver atualizarLeadExistente).
  if (!semObrigatoriedade) {
    validarObrigatoriosNaCriacao(schema.campos, { ...input, ...oportunidade });
  }

  // Regras do M8 (por status e condicionais) sobre o lead que vai nascer. Pelo
  // quadro, a categoria é a da coluna: conferidas ao gravar, na opção dela.
  const regras = await regrasAplicaveis(tenantId, schema);

  if (!oportunidade && !semObrigatoriedade) {
    lancarErroDasRegras(errosDasRegras(schema, regras, input));
  }

  // Status/origem/motivo só com opção ativa; tags viram keys (M3).
  const { input: comListas, tagsNovas } = await resolverOpcoesDoLead(schema.listas, input);

  // O criador já veio de um token válido deste tenant — só um responsável
  // escolhido explicitamente precisa ser conferido. O BOT (C2) nunca é
  // responsável: nem como padrão, nem escolhido (a validação o recusa).
  const criadorPodeSerResponsavel = papel !== ROLES.BOT;

  if (
    input.usuarioResponsavelId &&
    (input.usuarioResponsavelId !== usuarioId || !criadorPodeSerResponsavel)
  ) {
    await validarResponsavel(tenantId, input.usuarioResponsavelId);
  }

  // Duplicidade (M7) por último: só depois do resto válido, pra o aviso não
  // aparecer num formulário que ainda tem erro.
  if (await featureAtiva(tenantId, CRM_FEATURES.DUPLICIDADE)) {
    await garantirSemDuplicados(tenantId, input, { ignorarDuplicados });
  }

  // Tag nova entra na lista só quando tudo já foi validado.
  await gravarTagsNovas(tenantId, tagsNovas);

  // `customFields` vai como objeto puro — é o repository quem faz o
  // `JSON.stringify` (uma vez só). Stringificar aqui também gravaria uma
  // string dupla-serializada no JSONB em vez do objeto.
  // Distribuição automática (M12): só quando o payload não traz responsável
  // — um escolhido, mesmo o próprio criador, é respeitado.
  const contextoDistribuicao =
    input.usuarioResponsavelId === undefined ? await carregarContextoDistribuicao(tenantId) : null;
  const atribuicao = contextoDistribuicao
    ? await distribuir(tenantId, contextoDistribuicao, comListas)
    : null;
  // S2-016: quem nasce por bot, WhatsApp ou API cai na Entrada do funil padrão, se ligada.
  const etapaDeEntrada = oportunidade
    ? null
    : await etapaDeNascimentoDoFunilPadrao(tenantId, {
        naEntrada: origem !== ORIGENS_REGISTRO.MANUAL,
      });
  const criado = await criarLeadComOportunidade(
    tenantId,
    {
      ...comCustomFieldsArmazenaveis(comListas, definicoes),
      usuarioResponsavelId: atribuicao
        ? atribuicao.usuarioId
        : (input.usuarioResponsavelId ?? (criadorPodeSerResponsavel ? usuarioId : null)),
      atribuidoPorRegraId: atribuicao?.regraId ?? null,
    },
    {
      autorId: usuarioId ?? null,
      detalhes: atribuicao ? detalhesDaAtribuicao(atribuicao) : undefined,
    },
    oportunidade
      ? {
          ...oportunidade,
          conferir: (opcao, opcoes) => garantirRegrasDaPessoaNova(regras, input, opcao, opcoes),
        }
      : etapaDeEntrada
        ? { status: etapaDeEntrada }
        : undefined,
  );

  if (atribuicao) {
    await notificarAtribuicao(tenantId, {
      leadId: criado.id,
      leadNome: input.nome,
      atribuicao,
      criadorId: usuarioId,
    });
  }

  // Enriquecimento por CNPJ (M11b, modo automático): depois de salvo, na fila; nunca falha o POST.
  await agendarEnriquecimento(tenantId, [{ leadId: criado.id, cnpj: input.cnpj }]);
  // Pontuação (M14): soma das regras sobre o lead já gravado.
  await recalcularScoreDosLeads(tenantId, [criado.id]);

  return criado;
}

/**
 * O diff dos campos alterados vai pro histórico (M6), com `usuarioId` de
 * autor. `ultimaInteracaoEm` só entra no diff se veio no payload — quando
 * é a mudança de status que a atualiza, não é edição do usuário.
 *
 * @param {string} tenantId
 * @param {string} leadId
 * @param {AtualizarLeadInput} input
 * @param {string} [usuarioId] quem está editando (do token)
 * @param {{
 *   papel?: string,
 *   transacao?: {
 *     conferir: (lead: { updated_at: Date }, tx: import('@prisma/client').Prisma.TransactionClient) => Promise<void>,
 *     depoisDeGravar: (tx: import('@prisma/client').Prisma.TransactionClient, depois: any) => Promise<void>,
 *     detalhes?: Record<string, unknown>,
 *   },
 *   semRegras?: boolean,
 * }} [acesso]  papel de quem edita (M13: campo que ele não edita → 403). `transacao`: quem
 *   edita sem usuário (resposta de formulário, FM4) confere e grava o que é dele na mesma
 *   transação da edição, com o lead travado; `detalhes` vai no evento do histórico.
 *   `semRegras`: as regras do M8 não barram (o opt-out, direito do titular, C7)
 * @returns {Promise<Lead>}
 */
export async function atualizarLeadExistente(
  tenantId,
  leadId,
  entrada,
  usuarioId,
  { papel, transacao, semRegras = false } = {},
) {
  const { ignorarDuplicados, expectedUpdatedAt, ...semFlagDeDuplicidade } = entrada;
  const schema = await obterSchemaDoPapel(tenantId, papel);

  // Antes do primeiro nome derivado: só o que o usuário mandou conta.
  garantirEscritaPermitida(schema, semFlagDeDuplicidade);
  await garantirScoreNaoEditado(tenantId, semFlagDeDuplicidade);

  const normalizado = comContatoNormalizado(semFlagDeDuplicidade);

  if (normalizado.nome !== undefined && normalizado.nome.trim().length === 0) {
    throw erroDeValidacao('nome', 'Nome do lead não pode ser vazio', 'Informe o nome do lead');
  }

  // Primeiro nome (M10): segue o nome enquanto não foi editado à mão.
  const input = comPrimeiroNomeNaEdicao(
    normalizado,
    precisaDoLeadAtual(normalizado) ? await buscarLeadPorId(tenantId, leadId) : null,
  );

  const { definicoes } = schema;

  // Edição é parcial: só valida tipo/opções das chaves que vieram agora,
  // nunca exige que TODO campo obrigatório esteja neste payload. O que a
  // edição pode fazer é LIMPAR um campo (`null`) — isso sim é checado.
  validarCustomFields(definicoes, input.customFields);
  await validarUsuariosDosCampos(tenantId, definicoes, input.customFields);
  validarLimpezaDeObrigatorios(input, schema.campos, definicoes);

  if (!semRegras) {
    await validarRegrasNaEdicao(tenantId, leadId, input, schema);
  }

  await validarContatoRestante(tenantId, leadId, input);

  // Opção inativa que o lead já tinha continua aceita (só aí o lead é lido).
  const { input: comListas, tagsNovas } = await resolverOpcoesDoLead(schema.listas, input, () =>
    buscarLeadPorId(tenantId, leadId),
  );

  if (input.usuarioResponsavelId) {
    await validarResponsavel(tenantId, input.usuarioResponsavelId);
  }

  await validarDuplicidadeNaEdicao(tenantId, leadId, input, ignorarDuplicados);

  await gravarTagsNovas(tenantId, tagsNovas);

  const ignorar = input.ultimaInteracaoEm === undefined ? ['ultimaInteracaoEm'] : [];
  const avisos = { lista: [] };
  const leadAtualizado = await atualizarLeadComOportunidade(
    tenantId,
    leadId,
    comCustomFieldsArmazenaveis(comListas, definicoes),
    {
      autorId: usuarioId ?? null,
      montarDiff: (antes, depois) => diffDoLead(antes, depois, { ignorar }),
      ...(transacao?.detalhes ? { detalhes: transacao.detalhes } : {}),
    },
    {
      inatividade: await relogioDaInatividade(tenantId),
      ocultos: await pipelinesOcultos(tenantId, papel),
      conferir: async (lead, tx) => {
        if (expectedUpdatedAt) {
          await garantirVersaoDoLead(tenantId, leadId, lead, expectedUpdatedAt, papel);
        }

        await transacao?.conferir(lead, tx);
      },
      depoisDeGravar: transacao?.depoisDeGravar,
      avisos,
    },
  );

  // UPDATE ... RETURNING sem linha = id não existe (ou não é deste
  // tenant) — mesmo padrão de field-definitions.service.js, sem query
  // extra só pra checar antes.
  if (!leadAtualizado) {
    // M15: lead anonimizado existe, mas está travado (409); senão, 404.
    throw await erroDoLeadNaoEditado(tenantId, leadId, leadNaoEncontrado());
  }

  // M11b: só quando o PUT mexe no CNPJ (o job confere se ainda é o mesmo).
  if (input.cnpj) {
    await agendarEnriquecimento(tenantId, [{ leadId, cnpj: leadAtualizado.cnpj }]);
  }

  // Pontuação (M14): a resposta já sai com o score novo.
  const scores = await recalcularScoreDosLeads(tenantId, [leadId]);

  if (scores?.has(leadId)) {
    leadAtualizado.lead_score = scores.get(leadId);
  }

  // FC1: a probabilidade da principal voltou ao padrão do status. O aviso traz
  // a anterior, então só vai para quem vê o campo.
  const veProbabilidade = schema.campos.some((campo) => campo.chave === 'probabilidadeFechamento');

  return { ...formatarLead(leadAtualizado, schema), avisos: veProbabilidade ? avisos.lista : [] };
}

/**
 * Editar com versão antiga é 409 com o estado atual (P8): a edição de outra
 * pessoa não é sobrescrita. Sem `expectedUpdatedAt`, nada é conferido.
 *
 * @param {string} tenantId
 * @param {string} leadId
 * @param {{ updated_at: Date }} lead  a linha travada
 * @param {string} expectedUpdatedAt
 * @param {string | undefined} papel
 */
async function garantirVersaoDoLead(tenantId, leadId, lead, expectedUpdatedAt, papel) {
  if (new Date(expectedUpdatedAt).getTime() === new Date(lead.updated_at).getTime()) {
    return;
  }

  const mensagem = 'Este lead foi alterado por outra pessoa. Carregue a versão atual.';

  throw new AppError({
    statusCode: HTTP_STATUS.CONFLICT,
    code: ERROR_CODES.RESOURCE_CONFLICT,
    message: mensagem,
    fields: { lead: [mensagem] },
    details: { atual: await buscarLeadFormatado(tenantId, leadId, { papel }) },
  });
}

/**
 * Erros das regras sobre um lead no formato da API (criação, edição
 * mesclada, linha de import).
 *
 * @param {import('./field-schema.service.js').SchemaCampos} schema
 * @param {import('./regras-campos.service.js').Regra[]} regras
 * @param {Record<string, any>} lead
 */
export function errosDasRegras(schema, regras, lead) {
  if (regras.length === 0) {
    return [];
  }

  const listas = schema.listas ?? {};
  const labelDoStatus = Object.fromEntries(
    (listas[TIPOS_LISTA.STATUS] ?? []).map((opcao) => [opcao.key, opcao.label]),
  );

  return validarRegras(regras, lead, {
    categoriaDoStatus: categoriaDoStatus(listas, lead.status),
    labelDoStatus,
  });
}

/**
 * Lead resultante de uma edição parcial: chave omitida mantém, `null`
 * limpa; em `customFields`, o mesmo por chave.
 *
 * @param {Record<string, any>} atual  formato da API
 * @param {Record<string, any>} input
 */
export function aplicarEdicao(atual, input) {
  const definidos = Object.fromEntries(
    Object.entries(input).filter(([, valor]) => valor !== undefined),
  );

  return {
    ...atual,
    ...definidos,
    customFields: { ...atual.customFields, ...(input.customFields ?? {}) },
  };
}

/** @param {{ campo: string, mensagem: string }[]} erros */
function lancarErroDasRegras(erros) {
  if (erros.length > 0) {
    throw erroDeValidacao(erros[0].campo, erros[0].mensagem);
  }
}

/**
 * Edição (M8): as regras valem contra o lead RESULTANTE — mudar só o status
 * pra Perdido num lead sem motivo dá 400, mesmo sem o motivo no payload.
 *
 * @param {string} tenantId
 * @param {string} leadId
 * @param {AtualizarLeadInput} input
 * @param {import('./field-schema.service.js').SchemaCampos} schema
 */
async function validarRegrasNaEdicao(tenantId, leadId, input, schema) {
  const regras = await regrasAplicaveis(tenantId, schema);

  if (regras.length === 0) {
    return;
  }

  const atual = await buscarLeadPorId(tenantId, leadId);

  if (!atual) {
    throw leadNaoEncontrado();
  }

  lancarErroDasRegras(
    errosDasRegras(schema, regras, aplicarEdicao(leadParaApi(atual, schema), input)),
  );
}

/**
 * POST /crm/leads/duplicados — o formulário pergunta enquanto o usuário
 * digita (M7). Não salva nada; com a flag desligada, nunca há candidatos.
 *
 * @param {string} tenantId
 * @param {{ leadId?: string, email?: string, telefone?: string, cnpj?: string, cpf?: string }} input
 */
export async function checarDuplicados(tenantId, { leadId, ...dados }) {
  if (!(await featureAtiva(tenantId, CRM_FEATURES.DUPLICIDADE))) {
    return { duplicados: [] };
  }

  return { duplicados: await encontrarDuplicados(tenantId, dados, { ignorarId: leadId ?? null }) };
}

/**
 * Edição: só confere o que o payload muda em e-mail/telefone/CNPJ/CPF —
 * o lead atual só é lido quando o payload traz algum desses.
 *
 * @param {string} tenantId
 * @param {string} leadId
 * @param {AtualizarLeadInput} input
 * @param {boolean | undefined} ignorarDuplicados
 */
async function validarDuplicidadeNaEdicao(tenantId, leadId, input, ignorarDuplicados) {
  const tocaDuplicidade = Object.values(CAMPOS_DUPLICIDADE).some(
    ({ chave }) => typeof input[chave] === 'string',
  );

  if (!tocaDuplicidade || !(await featureAtiva(tenantId, CRM_FEATURES.DUPLICIDADE))) {
    return;
  }

  const atual = await buscarLeadPorId(tenantId, leadId);

  if (!atual) {
    throw leadNaoEncontrado();
  }

  const alterados = camposDeDuplicidadeAlterados(input, atual);

  if (Object.keys(alterados).length === 0) {
    return;
  }

  await garantirSemDuplicados(tenantId, alterados, { ignorarId: leadId, ignorarDuplicados });
}

/**
 * Fonte única pra formulário/filtro/mapeamento de import (docs/produto/crm-pessoas-e-campos.md,
 * decisão 5) — Camada 1 + Camada 2 visível pro tenant + Camada 3
 * (definições customizadas), no mesmo shape `{ chave, label, tipo, camada,
 * obrigatorio, ordem, visibilidade, opcoes? }`. Com `contexto` (M2), só os
 * campos visíveis nele — `create_form`, `detail`, `table` ou `filter`.
 *
 * @param {string} tenantId
 * @param {string} [contexto]
 * @param {{ papel?: string }} [acesso]  M13: sem os ocultos pro papel e com `acesso` (`edit`/`view`) em cada campo
 * @returns {Promise<Array<{ chave: string, label: string, tipo: string, camada: 1 | 2 | 3, obrigatorio: boolean, ordem: number, visibilidade: Record<string, boolean>, opcoes?: string[] | null }>>}
 */
export async function listarCamposDoTenant(tenantId, contexto, { papel } = {}) {
  const { campos } = await obterSchemaDoPapel(tenantId, papel);

  return contexto ? camposDoContexto(campos, contexto) : campos;
}

/**
 * POST /crm/leads/search — filtro combinando as 3 camadas + paginação.
 *
 * @param {string} tenantId
 * @param {import('./lead-filter.service.js').FiltroLeads & { paginacao: { pagina: number, tamanho: number } }} input
 * @param {{ papel?: string }} [acesso]  M13: filtro por campo oculto → 400 (campo desconhecido)
 * @returns {Promise<{ itens: Lead[], total: number, pagina: number, tamanho: number }>}
 */
export async function pesquisarLeads(tenantId, input, acesso = {}) {
  const { pagina, tamanho } = input.paginacao;
  const { itens, total } = await buscarLeadsFiltrados(
    tenantId,
    input,
    { limite: tamanho, offset: (pagina - 1) * tamanho },
    acesso,
  );

  return { itens, total, pagina, tamanho };
}

/**
 * Base comum da busca e do export: monta os campos ativos (uma vez só),
 * traduz o filtro e já devolve os leads com Camada 2 desligada removida.
 * `campos` vai junto pra quem chama (export) não buscar de novo.
 *
 * @param {string} tenantId
 * @param {import('./lead-filter.service.js').FiltroLeads} filtro
 * @param {{ limite: number, offset: number }} paginacao
 * @param {{ papel?: string }} [acesso]  papel de quem busca (M13); sem ele (export, só gestão), tudo
 */
export async function buscarLeadsFiltrados(tenantId, filtro, paginacao, { papel } = {}) {
  const { condicoes, schema, inatividade, ocultos } = await prepararFiltro(tenantId, filtro, papel);
  const { itens, total } = await buscarLeadsComFiltro(tenantId, condicoes, {
    ...paginacao,
    inatividade,
    ocultos,
  });

  return {
    itens: itens.map((lead) => formatarLead(lead, schema)),
    total,
    campos: schema.campos,
  };
}

/**
 * O filtro em condições SQL, com as flags e as permissões do papel: um só
 * caminho para tabela, export e quadro. O quadro já é de um pipeline visível e
 * compara o responsável da oportunidade.
 *
 * @param {string} tenantId
 * @param {import('./lead-filter.service.js').FiltroLeads} filtro
 * @param {string | undefined} papel
 * @param {{ colunaResponsavel?: import('@prisma/client').Prisma.Sql }} [noQuadro]
 */
export async function prepararFiltro(tenantId, filtro, papel, noQuadro) {
  const [schema, identificador, comArquivo, inatividade, ocultos] = await Promise.all([
    obterSchemaDoPapel(tenantId, papel),
    identificadorDaBusca(tenantId),
    featureAtiva(tenantId, CRM_FEATURES.ARQUIVO),
    relogioDaInatividade(tenantId),
    noQuadro ? [] : pipelinesOcultos(tenantId, papel),
  ]);

  // Arquivados e lixeira só existem com o arquivo ligado (M5).
  if (!comArquivo && filtro.situacao && filtro.situacao !== SITUACOES_LEAD.ATIVOS) {
    await garantirFeature(tenantId, CRM_FEATURES.ARQUIVO);
  }

  // "Esfriando" só existe com a inatividade ligada (M9).
  if (!inatividade && filtro.esfriando) {
    await garantirFeature(tenantId, CRM_FEATURES.INATIVIDADE);
  }

  // Faixa de score (M14): a chave da faixa vira os limites (exige `crm.score`).
  if (filtro.faixaScore) {
    await garantirFeature(tenantId, CRM_FEATURES.SCORE);
  }

  // M13: filtrar por faixa de valor revelaria o valor oculto para o papel.
  if (
    (filtro.valorMin !== undefined || filtro.valorMax !== undefined) &&
    !schema.campos.some((campo) => campo.chave === CHAVE_VALOR)
  ) {
    throw erroDeFiltro(CHAVE_VALOR, 'Campo desconhecido');
  }

  // FC4 + M13: "Cliente desde" e "Última compra" são datas de conversão.
  const comDatasDoCiclo = CHAVES_DAS_DATAS_DO_CICLO.filter((chave) => filtro[chave] !== undefined);

  if (
    comDatasDoCiclo.length > 0 &&
    !schema.campos.some((campo) => campo.chave === CAMPO_DAS_DATAS_DO_CICLO)
  ) {
    throw erroDeFiltro(comDatasDoCiclo[0], 'Campo desconhecido');
  }

  const faixaDoScore = filtro.faixaScore
    ? await limitesDaFaixa(tenantId, filtro.faixaScore)
    : undefined;
  const condicoes = montarCondicoes({ ...filtro, faixaDoScore }, camposParaFiltro(schema), {
    // M13: campo oculto pro papel não entra na busca textual (revelaria o valor).
    identificador: identificadorVisivel(identificador, schema),
    contato: contatoNaBusca(schema),
    comArquivo,
    agora: inatividade ?? undefined,
    ...(noQuadro ?? { pipelinesOcultos: ocultos }),
    ...(await contextoDoCiclo(tenantId, filtro, papel, { noQuadro, ocultos, comDatasDoCiclo })),
  });

  return { condicoes, schema, inatividade, ocultos };
}

/**
 * O que os filtros do ciclo de vida (FC4) precisam, só quando há algum: o fuso
 * do tenant (dias das datas) e, no quadro, os pipelines ocultos reais do papel
 * (o quadro não filtra a pessoa, mas o ciclo não pode contar pipeline oculto).
 *
 * @param {string} tenantId
 * @param {import('./lead-filter.service.js').FiltroLeads} filtro
 * @param {string | undefined} papel
 * @param {{ noQuadro?: object, ocultos: string[], comDatasDoCiclo: string[] }} contexto
 * @returns {Promise<{ fuso?: string, ocultosDoCiclo?: string[] }>}
 */
async function contextoDoCiclo(tenantId, filtro, papel, { noQuadro, ocultos, comDatasDoCiclo }) {
  if (!CHAVES_DO_FILTRO_DO_CICLO.some((chave) => filtro[chave] !== undefined)) {
    return {};
  }

  const [fuso, ocultosDoCiclo] = await Promise.all([
    comDatasDoCiclo.length > 0 ? fusoDoTenant(tenantId) : undefined,
    noQuadro ? pipelinesOcultos(tenantId, papel) : ocultos,
  ]);

  return { ...(fuso ? { fuso } : {}), ocultosDoCiclo };
}

/**
 * `customFields` por `chave` (API) → normalizado por tipo e indexado por
 * `id` do campo, como é gravado (`customFieldsParaArmazenamento`).
 *
 * @template {{ customFields?: Record<string, unknown> }} T
 * @param {T} input
 * @param {import('../types/index.js').FieldDefinition[]} definicoes
 * @returns {T}
 */
function comCustomFieldsArmazenaveis(input, definicoes) {
  if (input.customFields === undefined) {
    return input;
  }

  const tipoPorChave = new Map(definicoes.map((definicao) => [definicao.chave, definicao.tipo]));
  // Forma canônica por tipo (telefone só dígitos, e-mail minúsculo...) —
  // depois de validado, antes de trocar `chave` por `id`.
  const normalizados = Object.fromEntries(
    Object.entries(input.customFields).map(([chave, valor]) => [
      chave,
      valor === null ? null : normalizarValorDoTipo(tipoPorChave.get(chave), valor),
    ]),
  );

  return { ...input, customFields: customFieldsParaArmazenamento(definicoes, normalizados) };
}

/**
 * E-mail e telefone nativos na forma canônica dos tipos `email`/`telefone`
 * (a mesma do personalizado): telefone só dígitos, sem DDI 55; e-mail
 * minúsculo. `null` (limpar, na edição) passa direto. Leads gravados antes
 * disso podem ter máscara — o filtro compara pela forma normalizada.
 *
 * @template {{ email?: string | null, telefone?: string | null }} T
 * @param {T} input
 * @returns {T}
 */
function comContatoNormalizado(input) {
  const normalizado = { ...input };

  if (typeof input.telefone === 'string') {
    const telefone = normalizarTelefone(input.telefone);

    if (!telefone) {
      throw erroDeValidacao(
        'telefone',
        'Informe um telefone válido',
        'Informe um telefone com DDD ou com + e o código do país',
      );
    }

    normalizado.telefone = telefone;
  }

  if (typeof input.email === 'string') {
    normalizado.email = input.email.trim().toLowerCase();
  }

  return comDocumentosNormalizados(normalizado);
}

/**
 * CPF/CNPJ/CEP nativos (Camada 2, M11): validados e gravados na forma
 * canônica (só dígitos; CNPJ em [0-9A-Z]) nas escritas novas. Lead antigo
 * com máscara fica como está até alguém editar o campo.
 *
 * @template {Record<string, unknown>} T
 * @param {T} input
 * @returns {T}
 */
function comDocumentosNormalizados(input) {
  const normalizado = { ...input };

  for (const [chave, { tipo, label }] of Object.entries(DOCUMENTOS_NATIVOS)) {
    const valor = input[chave];

    if (typeof valor !== 'string' || valor.trim() === '') {
      continue;
    }

    if (!valorValidoParaTipo(tipo, valor)) {
      throw erroDeValidacao(chave, `${label} inválido`, `Informe um ${label} válido`);
    }

    normalizado[chave] = normalizarValorDoTipo(tipo, valor);
  }

  return normalizado;
}

/**
 * Personalizado do tipo `usuario` (M11): tem que ser um usuário ativo do
 * tenant — uma consulta só, e só se o payload tiver algum.
 *
 * @param {string} tenantId
 * @param {FieldDefinition[]} definicoes
 * @param {Record<string, unknown> | undefined} customFields
 */
async function validarUsuariosDosCampos(tenantId, definicoes, customFields) {
  const comUsuario = definicoes.filter(
    (definicao) =>
      definicao.tipo === TIPOS_CAMPO.USUARIO && !valorAusente(customFields?.[definicao.chave]),
  );

  if (comUsuario.length === 0) {
    return;
  }

  const ativos = new Set(
    (await listarUsuariosAtivosDoTenant(tenantId)).map((usuario) => usuario.id.toLowerCase()),
  );
  const invalido = comUsuario.find(
    (definicao) =>
      !ativos.has(
        String(
          /** @type {Record<string, unknown>} */ (customFields)[definicao.chave],
        ).toLowerCase(),
      ),
  );

  if (invalido) {
    throw erroDeValidacao(
      'customFields',
      `"${invalido.label}" precisa ser um usuário ativo desta conta`,
    );
  }
}

/**
 * `email`/`telefone` são cada um opcional isoladamente no schema Zod (não
 * dá pra expressar "A ou B obrigatório" por campo isolado) — quem garante
 * "pelo menos um dos dois" é aqui + `chk_leads_email_ou_telefone` no banco
 * como rede de segurança final. Só roda na criação: edição parcial nunca
 * limpa um campo pra `null` (ver comentário em `atualizarLeadExistente`).
 *
 * @param {CriarLeadInput} input
 */
function validarEmailOuTelefone(input) {
  if (!input.email && !input.telefone) {
    throw erroDeValidacao('email', 'Informe e-mail ou telefone');
  }
}

/**
 * Obrigatoriedade na criação, lida do resolver, pras três camadas: Camada 2
 * só entra em `campos` se estiver ligada, a Camada 1 pode ter sido marcada
 * obrigatória pelo tenant (M2) e o personalizado traz o `obrigatorio` da
 * definição. Só conta campo do formulário de criação (`exigidoNaCriacao`).
 *
 * @param {ReturnType<typeof import('./field-schema.service.js').montarCampos>} campos
 * @param {CriarLeadInput} input
 */
function validarObrigatoriosNaCriacao(campos, input) {
  for (const campo of campos) {
    if (!exigidoNaCriacao(campo) || CHAVES_OBRIGATORIEDADE_PROPRIA.has(campo.chave)) {
      continue;
    }

    // M13: "só ver" pro papel — não dá pra exigir de quem não pode preencher.
    if (campo.acesso === ACESSOS_CAMPO.VER) {
      continue;
    }

    const personalizado = campo.camada === CAMADA.CAMADA_3;
    const valor = personalizado ? input.customFields?.[campo.chave] : input[campo.chave];

    if (valorAusente(valor)) {
      throw erroDeValidacao(
        personalizado ? 'customFields' : campo.chave,
        `Informe o campo "${campo.label}"`,
        `"${campo.label}" é obrigatório`,
      );
    }
  }
}

/**
 * Campo oculto em TODOS os contextos é "desligado": o dado bruto não sai
 * na resposta HTTP, não só some da tela (docs/produto/crm-pessoas-e-campos.md).
 * Vale igual pras três camadas — coluna nativa (Camada 1 que pode ser
 * ocultada, Camada 2) e personalizado. Oculto só em alguns
 * contextos continua vindo; cada tela filtra pelo seu (`camposDoContexto`).
 *
 * Também aplica `formatarTelefoneBR`. `custom_fields` é gravado por `id`
 * do campo e volta por `chave` (`customFieldsParaApi`). Lead na lixeira
 * (só na busca `situacao: lixeira`) ganha `purga_em`.
 *
 * @param {Lead} lead
 * @param {Pick<import('./field-schema.service.js').SchemaCampos, 'campos' | 'definicoes'>} schema
 * @returns {Lead}
 */
function formatarLead(lead, { campos, definicoes }) {
  // `telefone` é nullable desde a migration 0009 (lead só com e-mail).
  const leadFormatado = {
    ...lead,
    telefone: lead.telefone ? formatarTelefoneBR(lead.telefone) : null,
  };
  const ligados = new Set(campos.map((campo) => campo.chave));

  if ('custom_fields' in lead) {
    const definicoesLigadas = definicoes.filter((definicao) => ligados.has(definicao.chave));

    leadFormatado.custom_fields = customFieldsParaApi(definicoesLigadas, lead.custom_fields);
  }

  for (const campo of CAMPOS_SISTEMA) {
    if (!ligados.has(campo.systemKey)) {
      delete leadFormatado[campo.coluna];
    }
  }

  // FC4: as datas do ciclo acompanham a data de conversão (M13).
  if (!ligados.has(CAMPO_DAS_DATAS_DO_CICLO)) {
    for (const coluna of COLUNAS_DAS_DATAS_DO_CICLO) {
      delete leadFormatado[coluna];
    }
  }

  if (lead.deleted_at) {
    leadFormatado.purga_em = dataDaPurga(lead.deleted_at);
  }

  return leadFormatado;
}

/**
 * Valida `customFields` contra os campos personalizados ativos (`crm_field`)
 * do tenant — é dado de banco por tenant, então não dá pra expressar isso
 * num schema Zod estático na borda (o "schema" de custom_fields muda
 * conforme o tenant e só existe em tempo de execução). Só chave e tipo:
 * obrigatoriedade é `validarObrigatoriosNaCriacao` (criação) e
 * `validarLimpezaDeObrigatorios` (edição).
 *
 * @param {import('../types/index.js').FieldDefinition[]} definicoes
 * @param {Record<string, unknown> | undefined} customFields
 */
function validarCustomFields(definicoes, customFields) {
  const valores = customFields ?? {};
  const definicaoPorChave = new Map(definicoes.map((definicao) => [definicao.chave, definicao]));

  for (const chave of Object.keys(valores)) {
    const definicao = definicaoPorChave.get(chave);

    if (!definicao) {
      throw erroDeValidacao(
        'customFields',
        `Campo customizado desconhecido: "${chave}"`,
        `"${chave}" não corresponde a nenhum campo cadastrado`,
      );
    }

    validarValorPorTipo(definicao, valores[chave]);
  }
}

/**
 * @param {import('../types/index.js').FieldDefinition} definicao
 * @param {unknown} valor
 */
function validarValorPorTipo(definicao, valor) {
  const erroDeTipo = () =>
    erroDeValidacao(
      'customFields',
      `Valor inválido para o campo "${definicao.label}"`,
      `"${definicao.label}" espera um valor do tipo ${definicao.tipo}`,
    );

  if (valorAusente(valor)) {
    return;
  } // obrigatoriedade é checada à parte

  // Regras por tipo: `tipos-campo.service.js` (as mesmas do import e do filtro).
  if (!valorValidoParaTipo(definicao.tipo, valor, definicao.opcoes)) {
    throw erroDeTipo();
  }
}

/**
 * Na edição, `email: null`/`telefone: null` limpa o campo — só é permitido
 * se o outro continuar preenchido (`chk_leads_email_ou_telefone`). Só
 * busca o lead atual quando o payload de fato limpa um dos dois.
 *
 * @param {string} tenantId
 * @param {string} leadId
 * @param {AtualizarLeadInput} input
 */
async function validarContatoRestante(tenantId, leadId, input) {
  if (input.email !== null && input.telefone !== null) {
    return;
  }

  const atual = await buscarLeadPorId(tenantId, leadId);

  if (!atual) {
    throw leadNaoEncontrado();
  }

  const email = input.email !== undefined ? input.email : atual.email;
  const telefone = input.telefone !== undefined ? input.telefone : atual.telefone;

  if (!email && !telefone) {
    throw erroDeValidacao(
      input.email === null ? 'email' : 'telefone',
      'O lead precisa manter e-mail ou telefone',
    );
  }
}

/**
 * Campo obrigatório (nativo obrigatório no resolver, ou definição de
 * Camada 3 obrigatória) não pode ser limpo com `null` na edição.
 *
 * @param {AtualizarLeadInput} input
 * @param {ReturnType<typeof import('./field-schema.service.js').montarCampos>} campos
 * @param {import('../types/index.js').FieldDefinition[]} definicoes
 */
function validarLimpezaDeObrigatorios(input, campos, definicoes) {
  for (const campo of campos) {
    if (campo.camada === CAMADA.CAMADA_3 || !campo.obrigatorio) {
      continue;
    }

    if (CHAVES_OBRIGATORIEDADE_PROPRIA.has(campo.chave)) {
      continue;
    }

    if (input[campo.chave] === null) {
      throw campoObrigatorioNaoPodeSerLimpo(campo.chave, campo.label);
    }
  }

  for (const definicao of definicoes) {
    if (definicao.obrigatorio && input.customFields?.[definicao.chave] === null) {
      throw campoObrigatorioNaoPodeSerLimpo('customFields', definicao.label);
    }
  }
}

/** @param {string} campo @param {string} label */
function campoObrigatorioNaoPodeSerLimpo(campo, label) {
  return erroDeValidacao(campo, `"${label}" é obrigatório e não pode ser limpo`);
}

/**
 * @param {string} tenantId
 * @param {string} usuarioId
 */
async function validarResponsavel(tenantId, usuarioId) {
  if (!(await buscarUsuarioAtivoDoTenant(tenantId, usuarioId))) {
    throw erroDeValidacao(
      'usuarioResponsavelId',
      'Responsável inválido',
      'Escolha um usuário ativo desta conta',
    );
  }
}

/**
 * O "agora" do lead esfriando (M9) — `null` com a flag `crm.inatividade`
 * desligada, e aí a leitura nem calcula (`esfriando_desde: null`).
 *
 * @param {string} tenantId
 * @returns {Promise<Date | null>}
 */
async function relogioDaInatividade(tenantId) {
  return (await featureAtiva(tenantId, CRM_FEATURES.INATIVIDADE)) ? new Date() : null;
}

function leadNaoEncontrado() {
  return erroNaoEncontrado('Lead não encontrado');
}
