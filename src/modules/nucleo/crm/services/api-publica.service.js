/**
 * @file Casos de uso da API pública interna do CRM (identificação, oportunidade, tags e links).
 */
import { AppError, erroDeConflito, erroNaoEncontrado } from '#core/errors/app-error.js';
import { featureAtiva, garantirFeature } from '#core/tenant/feature-flags.js';
import { moduloAtivo } from '#core/tenant/module-access.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';
import { formatarTelefoneBR } from '#shared/formatters/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  buscarPessoasParaVinculoNoBanco,
  buscarPessoasPorChaveDeTelefone,
  buscarSituacaoDaPessoa,
  comTravaDoTelefone,
} from '../adapters/crm-api-publica.repository.js';
import { buscarOportunidade } from '../adapters/crm-oportunidades.repository.js';
import { buscarStatusDoPipeline } from '../adapters/crm-options.repository.js';
import { buscarLeadPorId } from '../adapters/leads.repository.js';
import {
  ACAO_DE_DUPLICIDADE_NO_CONTRATO,
  ACAO_INFORMAR_DUPLICIDADE,
  ACESSOS_CAMPO,
  ACOES_CRM,
  ACOES_DUPLICIDADE,
  BUSCA_PARA_VINCULO,
  CAMPO_DAS_DATAS_DO_CICLO,
  CAMPO_DE_DUPLICIDADE_DO_CANAL,
  CAMPOS_DA_CRIACAO_PELO_CANAL,
  CATEGORIAS_STATUS,
  CHAVES_FORA_DA_EDICAO_PELA_API,
  CRM_FEATURES,
  MENSAGENS_API_PUBLICA,
  MODULO_CRM,
  MOTIVOS_SEM_MARKETING,
  ORIGEM_DO_CANAL,
  ORIGENS_ATOR,
  SITUACOES_DA_PESSOA_NA_API,
  TIPOS_LISTA,
} from '../constants.js';
import {
  atorSchema,
  buscarParaVinculoSchema,
  criarOportunidadeSchema,
  gerarLinkSchema,
  idDaOportunidadeSchema,
  idDaPessoaSchema,
  idDoFormularioSchema,
  identificarOuCriarPessoaSchema,
  identificarPessoaSchema,
  lerContextoSchema,
  listarCatalogoSchema,
  moverOportunidadeSchema,
  optOutSchema,
  patchDaPessoaSchema,
  registrarAtividadeSchema,
  tagsSchema,
  versaoSchema,
} from '../schemas/api-publica.schema.js';
import { exigir } from './acoes.service.js';
import { registrarAtividade as registrarAtividadeDoLead } from './atividades.service.js';
import { listarItens as listarItensDoCatalogo } from './catalogo.service.js';
import { obterRegras } from './duplicidade.service.js';
import { criarLinkDoFormulario } from './formulario-links.service.js';
import { atualizarLeadExistente, leadParaApi, registrarNovoLead } from './leads.service.js';
import { leadAnonimizadoNaoEditavel } from './lgpd.service.js';
import { buscadorDeTags } from './listas.service.js';
import {
  criarOportunidade as criarOportunidadeDoLead,
  listarOportunidadesDaPessoa,
  mudarStatusDaOportunidade,
} from './oportunidades.service.js';
import { garantirEscritaPermitida, obterSchemaDoPapel } from './permissoes.service.js';
import { chaveTelefone, comNonoDigitoCelular, normalizarTelefone } from './tipos-campo.service.js';
import {
  garantirOportunidadeVisivel,
  garantirPessoaVisivel,
  pipelinesOcultos,
} from './visibilidade-pipeline.service.js';

/**
 * SERVICE: a API pública do CRM para o atendimento (C3 e C7,
 * docs/bot/contratos.md), exposta por `public-api.js` como `Module.apiPublica`.
 *
 * Toda função recebe o `Ator` (C2) e o tenant vem só dele. Nada de regra nova
 * aqui: cada função confere a ação (`exigir`) e chama o service de sempre, com
 * o papel e o usuário do ator. Assim permissão por campo, regras, histórico,
 * outbox e autoria (o BOT aparece como "Assistente") vêm de graça.
 *
 * Pessoa na lixeira ou oculta por pipeline (D4): 404, como se não existisse.
 * Anonimizada: 409. Arquivada: 409 na escrita (como o link de formulário faz),
 * menos o opt-out, que é direito do titular.
 *
 * @typedef {import('#core/types/module.js').Ator} Ator
 * @typedef {{ id: string, pipelineId: string, statusKey: string, categoria: string, aberta: boolean, titulo?: string | null, valor?: number | null, atualizadoEm: Date }} ResumoDaOportunidade
 */

const PRIMEIRA = 0;

// ---------------------------------------------------------------------------
// Entrada
// ---------------------------------------------------------------------------

/**
 * O erro do Zod no mesmo 400 das rotas (`#core/errors/error-handler.js`).
 *
 * @template T
 * @param {import('zod').ZodType<T>} schema
 * @param {unknown} valor
 * @returns {T}
 */
function validar(schema, valor) {
  const resultado = schema.safeParse(valor);

  if (resultado.success) {
    return resultado.data;
  }

  /** @type {Record<string, string[]>} */
  const fields = {};

  for (const issue of resultado.error.issues) {
    const campo = issue.path.join('.') || 'entrada';

    (fields[campo] ??= []).push(issue.message);
  }

  throw new AppError({
    statusCode: HTTP_STATUS.BAD_REQUEST,
    code: ERROR_CODES.VALIDATION_ERROR,
    message: MENSAGENS_API_PUBLICA.REVISE_OS_CAMPOS,
    fields,
  });
}

/**
 * Ator bem formado e tenant com o CRM ativo (o mesmo 403 de `exigirModuloAtivo`).
 *
 * @param {Ator} ator
 * @returns {Promise<Ator>}
 */
async function validarAtor(ator) {
  const valido = validar(atorSchema, ator);

  await garantirCrmAtivo(valido.tenantId);

  return /** @type {Ator} */ (valido);
}

/** @param {string} tenantId */
async function garantirCrmAtivo(tenantId) {
  if (await moduloAtivo(tenantId, MODULO_CRM)) {
    return;
  }

  throw new AppError({
    statusCode: HTTP_STATUS.FORBIDDEN,
    code: ERROR_CODES.MODULE_NOT_ENABLED,
    message: 'Este módulo não está contratado para a sua conta',
    details: { moduleKey: MODULO_CRM },
  });
}

/**
 * Telefone na forma canônica (só dígitos, sem o 55; celular BR com o 9, S1-B02)
 * e a chave de comparação (sem o 9º dígito), a mesma de `dedup_telefone`.
 *
 * @param {string} telefone
 */
function telefoneDaEntrada(telefone) {
  const normalizado = normalizarTelefone(telefone);

  if (!normalizado) {
    throw new AppError({
      statusCode: HTTP_STATUS.BAD_REQUEST,
      code: ERROR_CODES.VALIDATION_ERROR,
      message: MENSAGENS_API_PUBLICA.TELEFONE_INVALIDO,
      fields: { telefone: [MENSAGENS_API_PUBLICA.TELEFONE_INVALIDO] },
    });
  }

  return {
    normalizado: comNonoDigitoCelular(normalizado),
    chave: /** @type {string} */ (chaveTelefone(normalizado)),
  };
}

// ---------------------------------------------------------------------------
// Pessoa
// ---------------------------------------------------------------------------

/**
 * A pessoa existe para o ator e aceita escrita: na lixeira ou oculta, 404;
 * anonimizada, 409; arquivada, 409.
 *
 * @param {Ator} ator
 * @param {string} pessoaId
 * @param {{ conferirVisibilidade?: boolean }} [opcoes]
 */
async function garantirPessoaEditavel(ator, pessoaId, { conferirVisibilidade = true } = {}) {
  const situacao = await buscarSituacaoDaPessoa(ator.tenantId, pessoaId);

  if (!situacao || situacao.naLixeira) {
    throw pessoaNaoEncontrada();
  }

  if (situacao.anonimizada) {
    throw leadAnonimizadoNaoEditavel();
  }

  if (situacao.arquivada) {
    throw erroDeConflito('lead', MENSAGENS_API_PUBLICA.PESSOA_ARQUIVADA);
  }

  if (conferirVisibilidade) {
    await garantirPessoaVisivel(ator.tenantId, pessoaId, ator.papel);
  }
}

/**
 * Só o id, para ligar a conversa à pessoa: não exige ação. Lixeira e
 * anonimizada não contam. Com mais de uma, a mesma resposta de
 * `identificarOuCriarPessoa`: `duplicidade` com os candidatos.
 *
 * @param {Ator} ator
 * @param {{ telefone: string }} entrada
 * @returns {Promise<{ pessoaId: string | null, duplicidade?: { acao: string, candidatos: string[] } }>}
 */
export async function identificarPessoa(ator, entrada) {
  const { tenantId } = await validarAtor(ator);
  const { chave } = telefoneDaEntrada(validar(identificarPessoaSchema, entrada).telefone);
  const existentes = await buscarPessoasPorChaveDeTelefone(tenantId, chave);

  if (existentes.length <= 1) {
    return { pessoaId: existentes[PRIMEIRA] ?? null };
  }

  const { pessoaId, duplicidade } = await comVariasPessoas(tenantId, existentes);

  return { pessoaId, duplicidade };
}

/**
 * Mais de uma pessoa com a mesma chave de telefone: decide a regra de
 * duplicidade do telefone (M7). `bloquear` devolve a mais antiga; `avisar` não
 * escolhe. Sem a flag ou sem a regra ativa, a mais antiga, com `informar`.
 *
 * @param {string} tenantId
 * @param {string[]} ids  da mais antiga para a mais nova
 */
async function comVariasPessoas(tenantId, ids) {
  const regra = (await featureAtiva(tenantId, CRM_FEATURES.DUPLICIDADE))
    ? (await obterRegras(tenantId)).regras.find(
        (item) => item.campo === CAMPO_DE_DUPLICIDADE_DO_CANAL && item.ativo,
      )
    : undefined;

  if (!regra) {
    return {
      pessoaId: ids[PRIMEIRA],
      criada: false,
      duplicidade: { acao: ACAO_INFORMAR_DUPLICIDADE, candidatos: ids },
    };
  }

  const acao = ACAO_DE_DUPLICIDADE_NO_CONTRATO[regra.acao];

  return {
    pessoaId: regra.acao === ACOES_DUPLICIDADE.BLOQUEAR ? ids[PRIMEIRA] : null,
    criada: false,
    duplicidade: { acao, candidatos: ids },
  };
}

/**
 * O 409 de duplicidade da criação (`garantirSemDuplicados`) no formato do
 * contrato. Outro erro: `null`.
 *
 * @param {unknown} erro
 */
function duplicidadeDoErro(erro) {
  if (!(erro instanceof AppError)) {
    return null;
  }

  const bloqueio = erro.code === ERROR_CODES.DUPLICATE_BLOCKED;

  if (!bloqueio && erro.code !== ERROR_CODES.DUPLICATE_WARNING) {
    return null;
  }

  const candidatos = /** @type {{ duplicados: { id: string, acao: string }[] }} */ (
    erro.details
  ).duplicados.map((duplicado) => duplicado.id);

  return {
    pessoaId: bloqueio ? candidatos[PRIMEIRA] : null,
    criada: false,
    duplicidade: {
      acao: ACAO_DE_DUPLICIDADE_NO_CONTRATO[
        bloqueio ? ACOES_DUPLICIDADE.BLOQUEAR : ACOES_DUPLICIDADE.AVISAR
      ],
      candidatos,
    },
  };
}

/**
 * Acha a pessoa pela chave do telefone ou a cria pelo canal. Nenhum dos dois
 * exige ação (D-C3-1: a criação pelo canal não depende de `pessoa.criar`).
 * Só a entrada do canal (`entrada.service.js`) chama esta função: uma
 * ferramenta do bot que crie pessoa por decisão própria usa outra função, que
 * exige `pessoa.criar`. Telefone e nome entram sem a permissão por
 * campo, e a criação não exige obrigatório nem regra do M8 (a conversa nunca
 * fica sem pessoa por isso); a origem do registro é o canal; o responsável vem
 * da distribuição automática, se ligada (nunca o BOT); o autor é o ator.
 *
 * Busca e criação rodam com a trava do telefone (`comTravaDoTelefone`): duas
 * mensagens do mesmo número ao mesmo tempo criam uma pessoa só. Trava ocupada
 * além do limite: 409.
 *
 * @param {Ator} ator
 * @param {{ canal: 'whatsapp' | 'instagram', telefone: string, handle?: string, nome?: string }} entrada
 * @returns {Promise<{ pessoaId: string | null, criada: boolean, duplicidade?: { acao: string, candidatos: string[] } }>}
 */
export async function identificarOuCriarPessoa(ator, entrada) {
  const { tenantId } = await validarAtor(ator);
  const { canal, telefone, nome } = validar(identificarOuCriarPessoaSchema, entrada);
  const { normalizado, chave } = telefoneDaEntrada(telefone);

  const resultado = await comTravaDoTelefone(tenantId, chave, () =>
    acharOuCriar(ator, { canal, nome, normalizado, chave }),
  );

  if (!resultado.travado) {
    throw erroDeConflito('telefone', MENSAGENS_API_PUBLICA.TELEFONE_OCUPADO);
  }

  return resultado.valor;
}

/**
 * O que roda com a trava do telefone.
 *
 * @param {Ator} ator
 * @param {{ canal: string, nome?: string, normalizado: string, chave: string }} pedido
 */
async function acharOuCriar(ator, { canal, nome, normalizado, chave }) {
  const { tenantId, usuarioId, papel } = ator;
  const existentes = await buscarPessoasPorChaveDeTelefone(tenantId, chave);

  if (existentes.length === 1) {
    return { pessoaId: existentes[PRIMEIRA], criada: false };
  }

  if (existentes.length > 1) {
    return comVariasPessoas(tenantId, existentes);
  }

  // D-C3-1: criar pela entrada do canal não exige `pessoa.criar`; a pessoa nasce
  // do recebimento, não de uma decisão do bot (como o opt-out).
  try {
    const { id } = await registrarNovoLead(
      tenantId,
      { nome: nome ?? formatarTelefoneBR(normalizado), telefone: normalizado },
      usuarioId,
      {
        papel,
        origem: ORIGEM_DO_CANAL[canal],
        semPermissaoPorCampo: CAMPOS_DA_CRIACAO_PELO_CANAL,
        semObrigatoriedade: true,
      },
    );

    return { pessoaId: id, criada: true };
  } catch (erro) {
    const duplicidade = duplicidadeDoErro(erro);

    if (duplicidade) {
      return duplicidade;
    }

    throw erro;
  }
}

/**
 * @param {{ arquivada: boolean, anonimizada: boolean }} situacao
 */
function situacaoDaPessoa(situacao) {
  if (situacao.anonimizada) {
    return SITUACOES_DA_PESSOA_NA_API.ANONIMIZADA;
  }

  if (situacao.arquivada) {
    return SITUACOES_DA_PESSOA_NA_API.ARQUIVADA;
  }

  return SITUACOES_DA_PESSOA_NA_API.ATIVA;
}

/**
 * Exige `pessoa.ler`. `campos`: só o que o papel lê (`view` ou `edit`), por
 * chave, os personalizados junto; `campos?` filtra dentro disso (chave que o
 * papel não lê é ignorada, sem erro). `cicloDeVida`: o estágio do FC4 (lead,
 * oportunidade, cliente), calculado sobre os pipelines que o papel vê; o ciclo
 * não é um campo da permissão, então sai com as datas do ciclo: só para quem
 * lê a Data de conversão (`CAMPO_DAS_DATAS_DO_CICLO`, como `formatarLead`),
 * senão `null`. `situacao`: ativa, arquivada ou anonimizada, sempre.
 * `oportunidades`: as fora da lixeira e do
 * arquivo, nos pipelines que o papel vê; `aberta` diz qual está aberta em cada
 * pipeline (regra de segunda venda, D-S0-4). O valor só sai para quem lê o campo.
 *
 * @param {Ator} ator
 * @param {string} pessoaId
 * @param {{ campos?: string[] }} [opcoes]
 * @returns {Promise<{ campos: Record<string, unknown>, cicloDeVida: string | null, situacao: string, oportunidades: ResumoDaOportunidade[] }>}
 */
export async function lerContextoPessoa(ator, pessoaId, opcoes) {
  const { tenantId, papel } = await validarAtor(ator);
  const id = validar(idDaPessoaSchema, pessoaId);
  const { campos: pedidos } = validar(lerContextoSchema, opcoes);

  await exigir(ator, ACOES_CRM.PESSOA_LER);
  await garantirPessoaVisivel(tenantId, id, papel);

  const [schema, linha, situacao, oportunidades] = await Promise.all([
    obterSchemaDoPapel(tenantId, papel),
    // D4: com a principal num pipeline oculto, o comercial sai nulo.
    pipelinesOcultos(tenantId, papel).then((ocultos) => buscarLeadPorId(tenantId, id, { ocultos })),
    buscarSituacaoDaPessoa(tenantId, id),
    listarOportunidadesDaPessoa(tenantId, id, { papel }),
  ]);

  if (!linha || !situacao) {
    throw pessoaNaoEncontrada();
  }

  const { customFields, ...nativos } = leadParaApi(linha, schema);
  const todos = { ...nativos, ...customFields };
  const campos = pedidos
    ? Object.fromEntries(Object.entries(todos).filter(([chave]) => pedidos.includes(chave)))
    : todos;

  return {
    campos,
    cicloDeVida: schema.campos.some((campo) => campo.chave === CAMPO_DAS_DATAS_DO_CICLO)
      ? (linha.ciclo_de_vida ?? null)
      : null,
    situacao: situacaoDaPessoa(situacao),
    oportunidades: oportunidades
      .filter((oportunidade) => !oportunidade.arquivadaEm)
      .map(resumoDaOportunidade),
  };
}

/**
 * S1-B13 (BC-04): o que o bot pode citar de produto e serviço. Não exige ação: o catálogo é
 * dado do negócio, como a FAQ (D-C3-4). Vale a flag `crm.catalogo` e o CRM ativo. Só itens
 * ativos, por nome; sem dado pessoal e sem `criadoEm`/`ativo`, que o bot não usa.
 *
 * @param {Ator} ator
 * @param {{ busca?: string, limite?: number }} [entrada]
 * @returns {Promise<{ itens: { id: string, nome: string, descricao: string | null,
 *   preco: { centavos: number, aPartirDe: boolean } | null, atualizadoEm: string }[],
 *   truncado: boolean }>}
 */
export async function listarCatalogo(ator, entrada) {
  const { tenantId } = await validarAtor(ator);
  const { busca, limite } = validar(listarCatalogoSchema, entrada);

  await garantirFeature(tenantId, CRM_FEATURES.CATALOGO);

  const { itens, truncado } = await listarItensDoCatalogo(tenantId, {
    busca,
    ativo: true,
    limite,
  });

  return {
    itens: itens.map(({ id, nome, descricao, preco, atualizadoEm }) => ({
      id,
      nome,
      descricao,
      preco,
      atualizadoEm,
    })),
    truncado,
  };
}

/**
 * A oportunidade já recortada pelo papel (`oportunidadeParaOPapel`): sem o
 * valor para quem não lê o campo. O título não tem campo: sai como na ficha.
 *
 * @param {Record<string, any>} oportunidade
 * @returns {ResumoDaOportunidade}
 */
function resumoDaOportunidade(oportunidade) {
  return {
    id: oportunidade.id,
    pipelineId: oportunidade.pipelineId,
    statusKey: oportunidade.status,
    categoria: oportunidade.categoria,
    aberta: oportunidade.categoria === CATEGORIAS_STATUS.ABERTO,
    titulo: oportunidade.titulo,
    ...('valor' in oportunidade ? { valor: oportunidade.valor } : {}),
    atualizadoEm: oportunidade.atualizadaEm,
  };
}

/**
 * Exige `pessoa.editar`. Campo sem permissão: 403 listando os campos. Versão
 * velha: 409 com o estado atual (`details.atual`). Trocar o responsável exige
 * também `responsavel.atribuir`. Tags, status e opt-out têm função própria.
 *
 * @param {Ator} ator
 * @param {string} pessoaId
 * @param {Record<string, unknown>} patch
 * @param {{ expectedUpdatedAt?: string }} [opcoes]
 */
export async function atualizarCamposPessoa(ator, pessoaId, patch, opcoes) {
  const { tenantId, usuarioId, papel } = await validarAtor(ator);
  const id = validar(idDaPessoaSchema, pessoaId);

  garantirSemChavesDeOutraFuncao(patch);

  const dados = validar(patchDaPessoaSchema, patch);
  const { expectedUpdatedAt } = validar(versaoSchema, opcoes);

  await exigir(ator, ACOES_CRM.PESSOA_EDITAR);

  if (dados.usuarioResponsavelId !== undefined) {
    await exigir(ator, ACOES_CRM.RESPONSAVEL_ATRIBUIR);
  }

  await garantirPessoaEditavel(ator, id);

  return atualizarLeadExistente(tenantId, id, { ...dados, expectedUpdatedAt }, usuarioId, {
    papel,
  });
}

/** @param {unknown} patch */
function garantirSemChavesDeOutraFuncao(patch) {
  if (!patch || typeof patch !== 'object') {
    return;
  }

  const proibidas = Object.keys(patch).filter((chave) =>
    Object.hasOwn(CHAVES_FORA_DA_EDICAO_PELA_API, chave),
  );

  if (proibidas.length === 0) {
    return;
  }

  throw new AppError({
    statusCode: HTTP_STATUS.BAD_REQUEST,
    code: ERROR_CODES.VALIDATION_ERROR,
    message: CHAVES_FORA_DA_EDICAO_PELA_API[proibidas[PRIMEIRA]],
    fields: Object.fromEntries(
      proibidas.map((chave) => [chave, [CHAVES_FORA_DA_EDICAO_PELA_API[chave]]]),
    ),
  });
}

/**
 * Adicionar ou remover tags: exige `tag.alterar` e poder editar o campo Tags.
 * Só tags que já existem: desconhecida é 400 com a lista em
 * `details.desconhecidas`; o Assistente nunca cria opção. A versão lida vai
 * junto: outra edição no meio dá 409, sem perder a dela.
 *
 * @param {Ator} ator
 * @param {string} pessoaId
 * @param {string[]} tags
 * @param {(atuais: string[], keys: string[]) => string[]} combinar
 */
async function alterarTags(ator, pessoaId, tags, combinar) {
  const { tenantId, usuarioId, papel } = await validarAtor(ator);
  const id = validar(idDaPessoaSchema, pessoaId);
  const textos = validar(tagsSchema, tags);

  await exigir(ator, ACOES_CRM.TAG_ALTERAR);

  const schema = await obterSchemaDoPapel(tenantId, papel);

  garantirEscritaPermitida(schema, { tags: textos });
  await garantirPessoaEditavel(ator, id);

  const encontrar = buscadorDeTags(schema.listas?.[TIPOS_LISTA.TAG] ?? []);
  const desconhecidas = textos.filter((texto) => !encontrar(texto));

  if (desconhecidas.length > 0) {
    const mensagem = `${MENSAGENS_API_PUBLICA.TAGS_DESCONHECIDAS}: ${desconhecidas.join(', ')}`;

    throw new AppError({
      statusCode: HTTP_STATUS.BAD_REQUEST,
      code: ERROR_CODES.VALIDATION_ERROR,
      message: mensagem,
      fields: { tags: [mensagem] },
      details: { desconhecidas },
    });
  }

  const keys = textos.map((texto) => /** @type {{ key: string }} */ (encontrar(texto)).key);

  const lead = await buscarLeadPorId(tenantId, id);

  if (!lead) {
    throw pessoaNaoEncontrada();
  }

  const atuais = /** @type {string[]} */ (lead.tags ?? []);
  const novas = combinar(atuais, keys);

  if (novas.length === atuais.length && novas.every((tag) => atuais.includes(tag))) {
    return { tags: atuais };
  }

  const atualizado = await atualizarLeadExistente(
    tenantId,
    id,
    { tags: novas, expectedUpdatedAt: new Date(lead.updated_at).toISOString() },
    usuarioId,
    { papel },
  );

  return { tags: /** @type {string[]} */ (atualizado.tags ?? []) };
}

/**
 * @param {Ator} ator
 * @param {string} pessoaId
 * @param {string[]} tags  key, label ou slug de tags existentes
 */
export function adicionarTags(ator, pessoaId, tags) {
  return alterarTags(ator, pessoaId, tags, (atuais, keys) => [...new Set([...atuais, ...keys])]);
}

/**
 * @param {Ator} ator
 * @param {string} pessoaId
 * @param {string[]} tags  key, label ou slug de tags existentes
 */
export function removerTags(ator, pessoaId, tags) {
  return alterarTags(ator, pessoaId, tags, (atuais, keys) =>
    atuais.filter((tag) => !keys.includes(tag)),
  );
}

// ---------------------------------------------------------------------------
// Oportunidade, atividade e formulário
// ---------------------------------------------------------------------------

/** Ações extras por categoria de destino: ganhar e perder são liberadas à parte. */
const ACAO_DA_CATEGORIA = Object.freeze({
  [CATEGORIAS_STATUS.GANHO]: ACOES_CRM.OPORTUNIDADE_GANHAR,
  [CATEGORIAS_STATUS.PERDIDO]: ACOES_CRM.OPORTUNIDADE_PERDER,
});

/**
 * @param {Ator} ator
 * @param {string} tenantId
 * @param {string} pipelineId
 * @param {string | undefined} statusKey
 */
async function exigirAcaoDaCategoria(ator, tenantId, pipelineId, statusKey) {
  if (!statusKey) {
    return;
  }

  const opcoes = await buscarStatusDoPipeline(tenantId, pipelineId);
  const categoria = opcoes.find((opcao) => opcao.key === statusKey)?.category;
  const acao = categoria ? ACAO_DA_CATEGORIA[categoria] : undefined;

  if (acao) {
    await exigir(ator, acao);
  }
}

/**
 * Exige `oportunidade.criar` (e `ganhar`/`perder` se já nascer fechada), pelo
 * `oportunidades.service`. Devolve o resumo, como em `lerContextoPessoa`.
 *
 * @param {Ator} ator
 * @param {string} pessoaId
 * @param {{ pipelineId: string, statusKey?: string, titulo?: string | null, valor?: number | null }} entrada
 * @returns {Promise<ResumoDaOportunidade>}
 */
export async function criarOportunidade(ator, pessoaId, entrada) {
  const { tenantId, usuarioId, papel } = await validarAtor(ator);
  const id = validar(idDaPessoaSchema, pessoaId);
  const { pipelineId, statusKey, titulo, valor } = validar(criarOportunidadeSchema, entrada);

  await exigir(ator, ACOES_CRM.OPORTUNIDADE_CRIAR);
  await exigirAcaoDaCategoria(ator, tenantId, pipelineId, statusKey);
  await garantirPessoaEditavel(ator, id);

  const criada = await criarOportunidadeDoLead(
    tenantId,
    id,
    { pipelineId, status: statusKey, titulo, valor },
    usuarioId,
    { papel },
  );

  return resumoDaOportunidade(criada);
}

/**
 * Exige `oportunidade.mover`; para Ganho, também `oportunidade.ganhar`; para
 * Perdido, `oportunidade.perder`. "A última gravação vence, com aviso" (P8):
 * `conflito` diz que outra pessoa mexeu antes. Perdido sem motivo (regra M8)
 * lança `CAMPOS_OBRIGATORIOS`.
 *
 * @param {Ator} ator
 * @param {string} oportunidadeId
 * @param {{ statusKey: string, campos?: { motivoPerda?: string | null, probabilidadeFechamento?: number | null }, expectedUpdatedAt?: string }} entrada
 * @returns {Promise<{ ok: true, conflito: boolean, avisos: unknown[] }>}
 */
export async function moverOportunidade(ator, oportunidadeId, entrada) {
  const { tenantId, usuarioId, papel } = await validarAtor(ator);
  const id = validar(idDaOportunidadeSchema, oportunidadeId);
  const { statusKey, campos = {}, expectedUpdatedAt } = validar(moverOportunidadeSchema, entrada);

  await exigir(ator, ACOES_CRM.OPORTUNIDADE_MOVER);
  await garantirOportunidadeVisivel(tenantId, id, papel);

  const deal = await buscarOportunidade(tenantId, id);

  if (!deal) {
    throw erroNaoEncontrado('Oportunidade não encontrada');
  }

  await exigirAcaoDaCategoria(ator, tenantId, deal.pipeline_id, statusKey);
  await garantirPessoaEditavel(ator, deal.lead_id, { conferirVisibilidade: false });

  const movida = await mudarStatusDaOportunidade(
    tenantId,
    id,
    { status: statusKey, ...campos, expectedUpdatedAt },
    usuarioId,
    { papel },
  );

  return { ok: true, conflito: movida.conflito, avisos: movida.avisos };
}

/**
 * Exige `atividade.criar` e a flag `crm.atividades`, como a rota. O autor é o ator.
 *
 * @param {Ator} ator
 * @param {string} pessoaId
 * @param {{ tipoKey: string, titulo: string, notas?: string | null, agendadaPara?: Date | null, concluida?: boolean }} entrada
 */
export async function registrarAtividade(ator, pessoaId, entrada) {
  const { tenantId, usuarioId } = await validarAtor(ator);
  const id = validar(idDaPessoaSchema, pessoaId);
  const { tipoKey, ...resto } = validar(registrarAtividadeSchema, entrada);

  await exigir(ator, ACOES_CRM.ATIVIDADE_CRIAR);
  await garantirFeature(tenantId, CRM_FEATURES.ATIVIDADES);
  await garantirPessoaEditavel(ator, id);

  return registrarAtividadeDoLead(tenantId, id, { tipo: tipoKey, ...resto }, usuarioId);
}

/**
 * Exige `formulario.gerar_link` e a flag `crm.formularios`. Link ativo da
 * pessoa no formulário é reaproveitado; o atendimento envia a URL.
 *
 * @param {Ator} ator
 * @param {string} pessoaId
 * @param {string} formId
 * @param {{ oportunidadeId?: string }} [opcoes]
 * @returns {Promise<{ url: string, expiraEm: Date }>}
 */
export async function gerarLinkFormulario(ator, pessoaId, formId, opcoes) {
  const { tenantId, usuarioId, papel } = await validarAtor(ator);
  const id = validar(idDaPessoaSchema, pessoaId);
  const formulario = validar(idDoFormularioSchema, formId);
  const { oportunidadeId } = validar(gerarLinkSchema, opcoes);

  await exigir(ator, ACOES_CRM.FORMULARIO_GERAR_LINK);
  await garantirFeature(tenantId, CRM_FEATURES.FORMULARIOS);
  await garantirPessoaVisivel(tenantId, id, papel);

  // Anonimizada, arquivada e oportunidade de outra pessoa: os erros do próprio service.
  const { url, link } = await criarLinkDoFormulario(tenantId, id, formulario, {
    oportunidadeId,
    usuarioId,
  });

  return { url, expiraEm: link.expiraEm };
}

// ---------------------------------------------------------------------------
// Opt-out (C7)
// ---------------------------------------------------------------------------

/**
 * Antes de todo envio de marketing. Sem ator: recebe o tenant (contrato C7).
 * Anonimizada vence opt-out, que vence arquivada; a lixeira conta como arquivada.
 *
 * @param {string} tenantId
 * @param {string} pessoaId
 * @returns {Promise<{ permitido: boolean, motivo?: string }>}
 */
export async function podeReceberMarketing(tenantId, pessoaId) {
  const tenant = validar(atorSchema.shape.tenantId, tenantId);
  const id = validar(idDaPessoaSchema, pessoaId);

  await garantirCrmAtivo(tenant);

  const situacao = await buscarSituacaoDaPessoa(tenant, id);

  if (!situacao) {
    throw pessoaNaoEncontrada();
  }

  if (situacao.anonimizada) {
    return { permitido: false, motivo: MOTIVOS_SEM_MARKETING.ANONIMIZADA };
  }

  if (situacao.optOut) {
    return { permitido: false, motivo: MOTIVOS_SEM_MARKETING.OPT_OUT };
  }

  if (situacao.arquivada || situacao.naLixeira) {
    return { permitido: false, motivo: MOTIVOS_SEM_MARKETING.ARQUIVADA };
  }

  return { permitido: true };
}

/**
 * Não exige ação: é direito do titular, e o Assistente sempre pode registrar.
 * Vale para pessoa arquivada e oculta por pipeline, e nenhuma regra do M8 a
 * barra. Anonimizada: `{ ok: true }` sem gravar nada (não há mais a quem
 * contatar). Na lixeira ou inexistente: 404. Ligar de novo mantém a data
 * da primeira vez (`leads.repository.js#montarAtribuicoes`). O histórico grava
 * o ator como autor e o canal em `detalhes.origemOptOut`.
 *
 * @param {Ator} ator
 * @param {string} pessoaId
 * @param {{ origem: 'whatsapp' | 'instagram' }} entrada
 * @returns {Promise<{ ok: true }>}
 */
export async function registrarOptOut(ator, pessoaId, entrada) {
  const { tenantId, usuarioId, papel } = await validarAtor(ator);
  const id = validar(idDaPessoaSchema, pessoaId);
  const { origem } = validar(optOutSchema, entrada);
  const situacao = await buscarSituacaoDaPessoa(tenantId, id);

  if (!situacao || situacao.naLixeira) {
    throw pessoaNaoEncontrada();
  }

  if (situacao.anonimizada) {
    return { ok: true };
  }

  // O campo do opt-out é só leitura no schema: `optOutMarketing` não passa
  // pela permissão por campo de nenhum papel.
  await atualizarLeadExistente(tenantId, id, { optOutMarketing: true }, usuarioId, {
    papel,
    semRegras: true,
    transacao: { conferir: async () => {}, detalhes: { origemOptOut: origem } },
  });

  return { ok: true };
}

function pessoaNaoEncontrada() {
  return erroNaoEncontrado('Lead não encontrado');
}

// ---------------------------------------------------------------------------
// Vínculo manual (S1-E06)
// ---------------------------------------------------------------------------

/** Papéis que podem vincular: a equipe. O BOT nunca (C3 v2). */
const PAPEIS_DA_EQUIPE = Object.freeze([ROLES.MASTER, ROLES.DONO, ROLES.OPERADOR]);

/** Campo oculto ao papel sai `null` na busca para vínculo. */
const campoOculto = (schema, chave) =>
  schema.restritos?.get(chave)?.acesso === ACESSOS_CAMPO.OCULTO;

/**
 * S1-E06: busca pessoas para o atendente escolher o vínculo da conversa.
 * Só a equipe (origem `usuario`, papel MASTER, DONO ou OPERADOR); o BOT leva
 * 403. Exige `pessoa.ler` e exatamente um entre `busca` e `ids`.
 *
 * Fora do resultado: lixeira, anonimizadas e pessoas só em pipeline oculto ao
 * papel. Arquivadas entram, com `situacao: 'arquivada'`. Campo que o papel não
 * lê sai `null`.
 *
 * @param {Ator} ator
 * @param {{ busca?: string, ids?: string[], limite?: number }} entrada
 * @returns {Promise<{ itens: { pessoaId: string, nome: string|null, telefone: string|null, email: string|null, situacao: 'ativa'|'arquivada', criadaEm: string }[] }>}
 */
export async function buscarPessoasParaVinculo(ator, entrada) {
  const valido = await validarAtor(ator);
  const { tenantId, papel } = valido;

  if (valido.origem !== ORIGENS_ATOR.USUARIO || !PAPEIS_DA_EQUIPE.includes(papel)) {
    throw new AppError({
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: ERROR_CODES.FORBIDDEN,
      message: MENSAGENS_API_PUBLICA.SOMENTE_EQUIPE_VINCULA,
    });
  }

  const {
    busca,
    ids,
    limite = BUSCA_PARA_VINCULO.LIMITE_PADRAO,
  } = validar(buscarParaVinculoSchema, entrada);

  await exigir(valido, ACOES_CRM.PESSOA_LER);

  const [schema, ocultos] = await Promise.all([
    obterSchemaDoPapel(tenantId, papel),
    pipelinesOcultos(tenantId, papel),
  ]);
  const linhas = await buscarPessoasParaVinculoNoBanco(tenantId, {
    busca,
    ids,
    limite,
    ocultos,
    usarEmail: !campoOculto(schema, 'email'),
    usarTelefone: !campoOculto(schema, 'telefone'),
  });

  return {
    itens: linhas.map((linha) => ({
      pessoaId: linha.id,
      nome: campoOculto(schema, 'nome') ? null : linha.nome,
      telefone: campoOculto(schema, 'telefone') ? null : linha.telefone,
      email: campoOculto(schema, 'email') ? null : linha.email,
      situacao: linha.arquivada
        ? SITUACOES_DA_PESSOA_NA_API.ARQUIVADA
        : SITUACOES_DA_PESSOA_NA_API.ATIVA,
      criadaEm: linha.criadaEm.toISOString(),
    })),
  };
}
