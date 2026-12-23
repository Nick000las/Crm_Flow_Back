/**
 * @file Casos de uso da API pública interna do CRM (identificação, oportunidade, tags e links).
 */
import { z } from 'zod';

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
  gravarOrigemDaPessoa,
} from '../adapters/crm-api-publica.repository.js';
import {
  buscarOportunidadeAbertaNoPipeline,
  comTravaDaSegundaVenda,
} from '../adapters/crm-destino-oportunidade.repository.js';
import { buscarSituacaoDosLinks } from '../adapters/crm-form-links.repository.js';
import { lerAutoresDosCampos } from '../adapters/crm-lead-events.repository.js';
import {
  buscarOportunidade,
  buscarOportunidadesAbertasDasPessoas,
} from '../adapters/crm-oportunidades.repository.js';
import { buscarStatusDoPipeline } from '../adapters/crm-options.repository.js';
import { buscarLeadPorId } from '../adapters/leads.repository.js';
import {
  ACAO_DE_DUPLICIDADE_NO_CONTRATO,
  ACAO_INFORMAR_DUPLICIDADE,
  ACESSOS_CAMPO,
  ACOES_CRM,
  ACOES_DUPLICIDADE,
  ALVO_DA_CRIACAO,
  AVISOS_SEGUNDA_VENDA,
  BUSCA_PARA_VINCULO,
  CAMADA,
  CAMPO_DAS_DATAS_DO_CICLO,
  CAMPO_DE_DUPLICIDADE_DO_CANAL,
  CAMPOS_DA_CRIACAO_PELO_CANAL,
  CATEGORIAS_STATUS,
  CHAVES_FORA_DA_EDICAO_PELA_API,
  CODIGO_DA_ORIGEM_ANUNCIO,
  CODIGO_PESSOA_ARQUIVADA,
  CRM_FEATURES,
  MENSAGENS_API_PUBLICA,
  MENSAGENS_CAMPOS_DO_BOT,
  MENSAGENS_DESTINO_OPORTUNIDADE,
  MODULO_CRM,
  MOEDA_DA_OPORTUNIDADE,
  MOTIVO_DESTINO_NAO_CONFIGURADO,
  MOTIVO_STATUS_MUDOU,
  MOTIVOS_DE_RECUSA_DA_ESCRITA,
  MOTIVOS_SEM_MARKETING,
  OPCAO_DE_ORIGEM_DO_ANUNCIO,
  ORIGEM_DA_EXTRACAO,
  ORIGEM_DO_AGENDAMENTO_PELO_LINK,
  ORIGEM_DO_CANAL,
  ORIGENS_ATOR,
  SITUACOES_DA_PESSOA_NA_API,
  TAGS_DO_BOT,
  TIPOS_FORA_DA_PROPOSTA,
  TIPOS_LISTA,
} from '../constants.js';
import {
  aplicarTagsSchema,
  atorSchema,
  buscarParaVinculoSchema,
  camposExtraidosSchema,
  criarOportunidadeSchema,
  gerarLinkSchema,
  idDaOportunidadeSchema,
  idDaPessoaSchema,
  idDoFormularioSchema,
  identificarOuCriarPessoaPeloAgendamentoSchema,
  identificarOuCriarPessoaSchema,
  identificarPessoaSchema,
  lerContextoSchema,
  listarCatalogoSchema,
  moverOportunidadeSchema,
  obterDestinoSchema,
  optOutSchema,
  origemDaExtracaoSchema,
  patchDaPessoaSchema,
  registrarAtividadeSchema,
  registrarOportunidadeDaAcaoSchema,
  resumirOportunidadesSchema,
  resumoDaConversaSchema,
  tagsSchema,
  versaoSchema,
} from '../schemas/api-publica.schema.js';
import { exigir, podeExecutar } from './acoes.service.js';
import {
  registrarAtividade as registrarAtividadeDoLead,
  registrarResumoDaConversa as registrarResumoDoLead,
} from './atividades.service.js';
import {
  alvoDaAutoria,
  camposColetaveisDoBot,
  camposProtegidos,
  coletavelPeloBot,
  erroDeCampoPreenchido,
  negacaoDosCampos,
  pendenciasDePreenchidos,
  recusaDaGravacao,
  semAsChaves,
  triarCamposDoBot,
} from './campos-pelo-bot.service.js';
import { listarItensParaOBot as listarItensDoCatalogo } from './catalogo.service.js';
import { resolverDestino } from './destino-oportunidade.service.js';
import { obterRegras } from './duplicidade.service.js';
import { etapaDeEntradaDoFunil } from './entrada-funil.service.js';
import { criarLinkDoFormulario } from './formulario-links.service.js';
import { atualizarLeadExistente, leadParaApi, registrarNovoLead } from './leads.service.js';
import { leadAnonimizadoNaoEditavel } from './lgpd.service.js';
import { buscadorDeTags } from './listas.service.js';
import {
  criarOportunidade as criarOportunidadeDoLead,
  editarOportunidade,
  listarOportunidadesDaPessoa,
  mudarStatusDaOportunidade,
  oportunidadeParaOPapel,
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
 * Anonimizada: 409. Arquivada: 409 na escrita, menos o opt-out, que é direito
 * do titular. Toda escrita passa por `garantirPessoaGravavelPeloBot` (S1-B11).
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
export function validar(schema, valor) {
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
export async function validarAtor(ator) {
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
 * A GUARDA ÚNICA das escritas do BOT em pessoa (S1-B11, C3 v2): a pessoa existe
 * para o ator e aceita escrita. Na lixeira ou oculta, 404; anonimizada, 409
 * (`details.motivo: 'pessoa_anonimizada'`); arquivada, 409 (`details.motivo:
 * 'pessoa_arquivada'`, `details.codigo: 'PESSOA_ARQUIVADA'`). Nunca grava.
 *
 * TODA escrita nova com ator BOT na API pública (campos, tags, oportunidade,
 * resumo...) tem de chamar esta função ANTES de gravar. A leitura
 * (`lerContextoPessoa`, `listarCatalogo`) não passa por ela, e `registrarOptOut`
 * é a única exceção (proteção do titular; ver a própria função). A guarda vale
 * também para a equipe, como já era.
 *
 * @param {Ator} ator
 * @param {string} pessoaId
 * @param {{ conferirVisibilidade?: boolean }} [opcoes]
 */
export async function garantirPessoaGravavelPeloBot(
  ator,
  pessoaId,
  { conferirVisibilidade = true } = {},
) {
  const situacao = await buscarSituacaoDaPessoa(ator.tenantId, pessoaId);

  if (!situacao || situacao.naLixeira) {
    throw pessoaNaoEncontrada();
  }

  if (situacao.anonimizada) {
    throw comMotivo(leadAnonimizadoNaoEditavel(), {
      motivo: MOTIVOS_DE_RECUSA_DA_ESCRITA.ANONIMIZADA,
    });
  }

  if (situacao.arquivada) {
    throw comMotivo(erroDeConflito('lead', MENSAGENS_API_PUBLICA.PESSOA_ARQUIVADA), {
      motivo: MOTIVOS_DE_RECUSA_DA_ESCRITA.ARQUIVADA,
      codigo: CODIGO_PESSOA_ARQUIVADA,
    });
  }

  if (conferirVisibilidade) {
    await garantirPessoaVisivel(ator.tenantId, pessoaId, ator.papel);
  }
}

/**
 * @param {AppError} erro
 * @param {{ motivo: string, codigo?: string }} details
 */
function comMotivo(erro, details) {
  erro.details = details;

  return erro;
}

/**
 * Só o id, para ligar a conversa à pessoa: não exige ação. Lixeira e
 * anonimizada não contam. Com mais de uma, a mesma resposta de
 * `identificarOuCriarPessoa`: `duplicidade` com os candidatos.
 *
 * `situacao` (C3 v2, S1-B11) acompanha o `pessoaId` escolhido: `ativa` ou
 * `arquivada`. Sem pessoa escolhida, não vem.
 *
 * @param {Ator} ator
 * @param {{ telefone: string }} entrada
 * @returns {Promise<{ pessoaId: string | null, situacao?: 'ativa' | 'arquivada', duplicidade?: { acao: string, candidatos: string[] } }>}
 */
export async function identificarPessoa(ator, entrada) {
  const { tenantId } = await validarAtor(ator);
  const { chave } = telefoneDaEntrada(validar(identificarPessoaSchema, entrada).telefone);
  const existentes = await buscarPessoasPorChaveDeTelefone(tenantId, chave);

  if (existentes.length <= 1) {
    return comSituacao(tenantId, { pessoaId: existentes[PRIMEIRA] ?? null });
  }

  const { pessoaId, duplicidade } = await comVariasPessoas(tenantId, existentes);

  return comSituacao(tenantId, { pessoaId, duplicidade });
}

/**
 * S1-B11 (C3 v2): a identificação devolve a `situacao` da pessoa escolhida, para o canal avisar
 * o atendente quando a conversa cai numa pessoa arquivada. A busca pelo telefone já exclui a
 * lixeira e a anonimizada, então sai `ativa` ou `arquivada`. Pessoa criada agora é `ativa`, sem
 * nova leitura. Sem `pessoaId` (duplicidade `avisar`), o resultado sai como veio.
 *
 * @template {{ pessoaId: string | null, criada?: boolean }} R
 * @param {string} tenantId
 * @param {R} resultado
 * @returns {Promise<R & { situacao?: 'ativa' | 'arquivada' }>}
 */
async function comSituacao(tenantId, resultado) {
  if (!resultado.pessoaId) {
    return resultado;
  }

  if (resultado.criada) {
    return { ...resultado, situacao: SITUACOES_DA_PESSOA_NA_API.ATIVA };
  }

  const situacao = await buscarSituacaoDaPessoa(tenantId, resultado.pessoaId);

  return {
    ...resultado,
    situacao: situacao?.arquivada
      ? SITUACOES_DA_PESSOA_NA_API.ARQUIVADA
      : SITUACOES_DA_PESSOA_NA_API.ATIVA,
  };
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
 * Com `pessoaId`, a resposta traz `situacao` (`ativa` ou `arquivada`, C3 v2,
 * S1-B11): a arquivada é achada e ligada, nunca recriada, e o canal avisa o
 * atendente.
 *
 * Com `origem` (S2-E05: código do link `wa.me` ou anúncio), a origem vai para a pessoa que ainda não
 * tem nenhuma e para as oportunidades dela sem origem, achada ou recém-criada; quem já tem origem
 * não muda. Falha ao gravar a origem derruba a chamada (o atendimento repete: é idempotente).
 *
 * @param {Ator} ator
 * @param {{ canal: 'whatsapp' | 'instagram', telefone: string, handle?: string, nome?: string, origem?: { codigo: string, detalhe?: string | null } }} entrada
 * @returns {Promise<{ pessoaId: string | null, criada: boolean, situacao?: 'ativa' | 'arquivada', duplicidade?: { acao: string, candidatos: string[] } }>}
 */
export async function identificarOuCriarPessoa(ator, entrada) {
  const { tenantId } = await validarAtor(ator);
  const { canal, telefone, nome, origem } = validar(identificarOuCriarPessoaSchema, entrada);
  const { normalizado, chave } = telefoneDaEntrada(telefone);

  const resultado = await comTravaDoTelefone(tenantId, chave, async () => {
    const achada = await acharOuCriar(ator, {
      origemDoRegistro: ORIGEM_DO_CANAL[canal],
      nome,
      normalizado,
      chave,
    });

    if (origem && achada.pessoaId) {
      await gravarOrigemDaPessoa(tenantId, achada.pessoaId, {
        codigo: origem.codigo,
        detalhe: origem.detalhe,
        opcoes: opcoesDeOrigem(origem.codigo),
      });
    }

    return achada;
  });

  if (!resultado.travado) {
    throw erroDeConflito('telefone', MENSAGENS_API_PUBLICA.TELEFONE_OCUPADO);
  }

  return comSituacao(tenantId, resultado.valor);
}

/**
 * S3-B01: a pessoa do link público de autoagendamento da agenda, pelo telefone, como a entrada
 * do canal (mesma trava do telefone e mesma regra de duplicidade), mas com origem `formulario`.
 * Quem chama não aprende se a pessoa já existia: o retorno só serve para a agenda gravar o id. O
 * nome digitado na página só vale para a pessoa nova; a que já existe não muda (ninguém troca o
 * nome de outro cliente pelo link). Mais de uma pessoa com o telefone e regra que só avisa:
 * `pessoaId: null` (nunca se escolhe entre elas).
 *
 * @param {Ator} ator
 * @param {{ telefone: string, nome: string }} entrada
 * @returns {Promise<{ pessoaId: string | null }>}
 */
export async function identificarOuCriarPessoaPeloAgendamento(ator, entrada) {
  const { tenantId } = await validarAtor(ator);
  const { telefone, nome } = validar(identificarOuCriarPessoaPeloAgendamentoSchema, entrada);
  const { normalizado, chave } = telefoneDaEntrada(telefone);
  const resultado = await comTravaDoTelefone(tenantId, chave, () =>
    acharOuCriar(ator, {
      origemDoRegistro: ORIGEM_DO_AGENDAMENTO_PELO_LINK,
      nome,
      normalizado,
      chave,
    }),
  );

  if (!resultado.travado) {
    throw erroDeConflito('telefone', MENSAGENS_API_PUBLICA.TELEFONE_OCUPADO);
  }

  return { pessoaId: resultado.valor.pessoaId ?? null };
}

/**
 * As opções da lista "Origem do lead" que a origem pode ocupar, da preferida para a outra: o
 * anúncio vira "Tráfego pago"; o código do link, a opção de mesma chave (`site-botao` ou
 * `site_botao`).
 *
 * @param {string} codigo
 */
function opcoesDeOrigem(codigo) {
  return codigo === CODIGO_DA_ORIGEM_ANUNCIO
    ? [OPCAO_DE_ORIGEM_DO_ANUNCIO]
    : [...new Set([codigo, codigo.replaceAll('-', '_')])];
}

/**
 * O que roda com a trava do telefone.
 *
 * @param {Ator} ator
 * @param {{ origemDoRegistro: string, nome?: string, normalizado: string, chave: string }} pedido
 */
async function acharOuCriar(ator, { origemDoRegistro, nome, normalizado, chave }) {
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
        origem: origemDoRegistro,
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
 * S1-F03 (C3 v2): os campos que o papel do ator lê (`view` ou `edit`), nativos e personalizados.
 * Com o ator BOT, é o que o dono liberou na coluna BOT. Não exige ação: é só a lista de campos,
 * sem dado de pessoa. Só os que `lerContextoPessoa` devolve (nativos com coluna e personalizados).
 * Campo de seleção traz `opcoes` (valor e rótulo), para quem for escrever o valor em um texto.
 *
 * @param {Ator} ator
 * @returns {Promise<{ campos: { chave: string, rotulo: string, tipo: string, sensivel: boolean,
 *   opcoes?: { valor: string, rotulo: string }[] }[] }>}
 */
export async function listarCamposLegiveis(ator) {
  const { tenantId, papel } = await validarAtor(ator);
  const schema = await obterSchemaDoPapel(tenantId, papel);

  return {
    campos: schema.campos
      .filter((campo) => campo.coluna || campo.camada === CAMADA.CAMADA_3)
      .map((campo) => ({
        chave: campo.chave,
        rotulo: campo.label,
        tipo: campo.tipo,
        sensivel: Boolean(campo.sensivel),
        ...(campo.opcoesLista
          ? {
              opcoes: campo.opcoesLista.map(({ key, label }) => ({ valor: key, rotulo: label })),
            }
          : {}),
      })),
  };
}

/**
 * S1-B13 (BC-04): o que o bot pode citar de produto e serviço. Não exige ação: o catálogo é
 * dado do negócio, como a FAQ (D-C3-4). Vale a flag `crm.catalogo` e o CRM ativo. Só itens
 * ativos, por nome; sem dado pessoal e sem `criadoEm`/`ativo`, que o bot não usa.
 *
 * @param {Ator} ator
 * @param {{ busca?: string, limite?: number }} [entrada]
 * @returns {Promise<{ itens: ({ id: string, nome: string, descricao: string | null,
 *   preco: { centavos: number, aPartirDe: boolean } | null, atualizadoEm: string }
 *   & Record<string, unknown>)[], truncado: boolean }>}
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

  // S2-AJ02: os campos estruturados preenchidos (tipo, composição, prazo, preço especial
  // vigente no lugar de `preco`, com `precoCheio`) seguem junto; `ativo` e `criadoEm`, não.
  return {
    itens: itens.map((item) => {
      const paraOBot = { ...item };

      delete paraOBot.ativo;
      delete paraOBot.criadoEm;

      return paraOBot;
    }),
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
export function resumoDaOportunidade(oportunidade) {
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

  await garantirPessoaGravavelPeloBot(ator, id);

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
  await garantirPessoaGravavelPeloBot(ator, id);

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

/** Motivo de `aplicarTagsPeloBot` quando a pessoa não aceita gravação (C3 v2). */
const MOTIVO_SEM_TAG_PELO_BOT = Object.freeze({
  ANONIMIZADA: 'pessoa_anonimizada',
  ARQUIVADA: 'pessoa_arquivada',
});

/**
 * Tag pedida pelo bot: id (key) ou nome exato, sem diferenciar maiúscula e
 * espaços nas pontas. Nada de slug nem de busca parcial: o bot não adivinha.
 *
 * @param {{ key: string, label: string }[]} tags
 * @param {string} texto
 */
function casarTagPeloBot(tags, texto) {
  const limpo = texto.trim();
  const minusculo = limpo.toLowerCase();

  return (
    tags.find((tag) => tag.key === limpo) ??
    tags.find((tag) => tag.label.trim().toLowerCase() === minusculo)
  );
}

/**
 * S1-B09 (CRM-05): o bot aplica tags que já existem no tenant. Só tag ativa
 * entra; desconhecida ou desativada volta em `ignoradas` (o bot nunca cria
 * opção de lista, C3 v2). Repetir não duplica e não grava de novo. Exige
 * `tag.alterar` e poder editar o campo Tags (C2). Arquivada e anonimizada não
 * gravam: devolvem `motivo`. A gravação passa por `atualizarLeadExistente`, com
 * o usuário do BOT, então o histórico sai com a autoria "Assistente".
 *
 * `aplicadas` traz as keys das tags pedidas que estão na pessoa ao fim
 * (as que já estavam também), para o bot saber o que ficou.
 *
 * @param {Ator} ator
 * @param {string} pessoaId
 * @param {{ tags: string[] }} entrada
 * @returns {Promise<{ aplicadas: string[], ignoradas: string[] } | { aplicadas: never[], motivo: string }>}
 */
export async function aplicarTagsPeloBot(ator, pessoaId, entrada) {
  const { tenantId, usuarioId, papel } = await validarAtor(ator);
  const id = validar(idDaPessoaSchema, pessoaId);
  const { tags: pedidas } = validar(aplicarTagsSchema, entrada);

  await exigir(ator, ACOES_CRM.TAG_ALTERAR);

  const schema = await obterSchemaDoPapel(tenantId, papel);

  garantirEscritaPermitida(schema, { tags: pedidas });

  const situacao = await buscarSituacaoDaPessoa(tenantId, id);

  if (!situacao || situacao.naLixeira) {
    throw pessoaNaoEncontrada();
  }

  await garantirPessoaVisivel(tenantId, id, papel);

  if (situacao.anonimizada || situacao.arquivada) {
    return {
      aplicadas: [],
      motivo: situacao.anonimizada
        ? MOTIVO_SEM_TAG_PELO_BOT.ANONIMIZADA
        : MOTIVO_SEM_TAG_PELO_BOT.ARQUIVADA,
    };
  }

  const lead = await buscarLeadPorId(tenantId, id);

  if (!lead) {
    throw pessoaNaoEncontrada();
  }

  const tagsDoTenant = /** @type {{ key: string, label: string, ativo: boolean }[]} */ (
    schema.listas?.[TIPOS_LISTA.TAG] ?? []
  );
  /** @type {string[]} */
  const aplicadas = [];
  /** @type {string[]} */
  const ignoradas = [];

  for (const texto of pedidas) {
    const tag = casarTagPeloBot(tagsDoTenant, texto);

    if (!tag?.ativo) {
      ignoradas.push(texto);
      continue;
    }

    if (!aplicadas.includes(tag.key)) {
      aplicadas.push(tag.key);
    }
  }

  const atuais = /** @type {string[]} */ (lead.tags ?? []);
  const novas = [...new Set([...atuais, ...aplicadas])];

  if (novas.length !== atuais.length) {
    await atualizarLeadExistente(
      tenantId,
      id,
      { tags: novas, expectedUpdatedAt: new Date(lead.updated_at).toISOString() },
      usuarioId,
      { papel },
    );
  }

  return { aplicadas, ignoradas };
}

/**
 * S1-B09 (CRM-05): as tags que o bot pode propor numa rodada, ou seja, as que
 * `aplicarTagsPeloBot` gravaria hoje: ativas, com `tag.alterar` liberada e o
 * campo Tags liberado para edição na coluna BOT (C2). Sem uma das duas, lista
 * vazia: nada é proposto. Só o ator BOT; é metadado (sem dado de pessoa). A
 * gravação confere tudo de novo. Até `TAGS_DO_BOT.MAXIMO`, na ordem da lista.
 *
 * @param {Ator} ator  papel BOT, origem `bot`
 * @returns {Promise<{ tags: { chave: string, rotulo: string }[] }>}
 */
export async function listarTagsDoBot(ator) {
  const valido = await validarAtor(ator);

  garantirAtorBot(valido);

  if (!(await podeExecutar(valido, ACOES_CRM.TAG_ALTERAR))) {
    return { tags: [] };
  }

  const schema = await obterSchemaDoPapel(valido.tenantId, valido.papel);

  if (schema.restritos?.has(TAGS_DO_BOT.CAMPO)) {
    return { tags: [] };
  }

  const tags = /** @type {{ key: string, label: string, ativo: boolean }[]} */ (
    schema.listas?.[TIPOS_LISTA.TAG] ?? []
  );

  return {
    tags: tags
      .filter((tag) => tag.ativo)
      .slice(0, TAGS_DO_BOT.MAXIMO)
      .map((tag) => ({ chave: tag.key, rotulo: tag.label })),
  };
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
  await garantirPessoaGravavelPeloBot(ator, id);

  const criada = await criarOportunidadeDoLead(
    tenantId,
    id,
    // S2-016: sem etapa pedida, a oportunidade nasce na Entrada do funil, se ligada.
    {
      pipelineId,
      status: statusKey ?? (await etapaDeEntradaDoFunil(tenantId, pipelineId)) ?? undefined,
      titulo,
      valor,
    },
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
    throw erroNaoEncontrado('Negócio não encontrado');
  }

  await exigirAcaoDaCategoria(ator, tenantId, deal.pipeline_id, statusKey);
  await garantirPessoaGravavelPeloBot(ator, deal.lead_id, { conferirVisibilidade: false });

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
 * @param {{ tipoKey: string, titulo: string, notas?: string | null, agendadaPara?: Date | null, concluida?: boolean, origem?: 'agenda' }} entrada
 */
export async function registrarAtividade(ator, pessoaId, entrada) {
  const { tenantId, usuarioId } = await validarAtor(ator);
  const id = validar(idDaPessoaSchema, pessoaId);
  const { tipoKey, ...resto } = validar(registrarAtividadeSchema, entrada);

  await exigir(ator, ACOES_CRM.ATIVIDADE_CRIAR);
  await garantirFeature(tenantId, CRM_FEATURES.ATIVIDADES);
  await garantirPessoaGravavelPeloBot(ator, id);

  return registrarAtividadeDoLead(tenantId, id, { tipo: tipoKey, ...resto }, usuarioId);
}

/**
 * S1-B10: o resumo da conversa vira uma atividade concluída do tipo WhatsApp e
 * leva a última interação da pessoa a agora (o que zera o "esfriando"). Quem
 * gera o resumo é o atendimento; aqui só se grava. Exige `atividade.criar` e a
 * flag `crm.atividades`, como `registrarAtividade`; o autor é o ator.
 *
 * Idempotente por conversa + período (`periodo` opcional): repetir devolve a
 * atividade que já existe, com `criada: false`. Pessoa arquivada ou anonimizada
 * não recebe nada: volta `{ registrada: false, motivo }` (não lança, para o
 * encerramento da conversa não falhar por isso). Na lixeira ou oculta: 404.
 *
 * @param {Ator} ator
 * @param {string} pessoaId
 * @param {{ conversaId: string, resumo: string, periodo?: string }} entrada
 * @returns {Promise<{ registrada: true, criada: boolean, atividade: object } | { registrada: false, motivo: 'arquivada' | 'anonimizada' }>}
 */
export async function registrarResumoDaConversa(ator, pessoaId, entrada) {
  const { tenantId, usuarioId, papel } = await validarAtor(ator);
  const id = validar(idDaPessoaSchema, pessoaId);
  const { conversaId, resumo, periodo } = validar(resumoDaConversaSchema, entrada);

  await exigir(ator, ACOES_CRM.ATIVIDADE_CRIAR);
  await garantirFeature(tenantId, CRM_FEATURES.ATIVIDADES);

  const situacao = await buscarSituacaoDaPessoa(tenantId, id);

  if (!situacao || situacao.naLixeira) {
    throw pessoaNaoEncontrada();
  }

  await garantirPessoaVisivel(tenantId, id, papel);

  if (situacao.anonimizada) {
    return { registrada: false, motivo: SITUACOES_DA_PESSOA_NA_API.ANONIMIZADA };
  }

  if (situacao.arquivada) {
    return { registrada: false, motivo: SITUACOES_DA_PESSOA_NA_API.ARQUIVADA };
  }

  const referencia = periodo ? `conversa:${conversaId}:${periodo}` : `conversa:${conversaId}`;
  const { atividade, criada } = await registrarResumoDoLead(
    tenantId,
    id,
    { resumo, referencia },
    usuarioId,
  );

  return { registrada: true, criada, atividade };
}

/**
 * Exige `formulario.gerar_link` e a flag `crm.formularios`. Link ativo da
 * pessoa no formulário é reaproveitado; o atendimento envia a URL.
 *
 * `linkId` foi acrescentado em S2-E02 (aditivo): o atendimento guarda qual link saiu
 * para mostrar "enviada", "preenchida" ou "expirada" depois.
 *
 * @param {Ator} ator
 * @param {string} pessoaId
 * @param {string} formId
 * @param {{ oportunidadeId?: string }} [opcoes]
 * @returns {Promise<{ url: string, expiraEm: Date, linkId: string }>}
 */
export async function gerarLinkFormulario(ator, pessoaId, formId, opcoes) {
  const { tenantId, usuarioId } = await validarAtor(ator);
  const id = validar(idDaPessoaSchema, pessoaId);
  const formulario = validar(idDoFormularioSchema, formId);
  const { oportunidadeId } = validar(gerarLinkSchema, opcoes);

  await exigir(ator, ACOES_CRM.FORMULARIO_GERAR_LINK);
  await garantirFeature(tenantId, CRM_FEATURES.FORMULARIOS);
  await garantirPessoaGravavelPeloBot(ator, id);

  // Oportunidade de outra pessoa: o erro do próprio service.
  const { url, link } = await criarLinkDoFormulario(tenantId, id, formulario, {
    oportunidadeId,
    usuarioId,
  });

  return { url, expiraEm: link.expiraEm, linkId: link.id };
}

/** Links por consulta da situação (a conversa mostra até 20 envios). */
const LIMITE_DE_LINKS_NA_CONSULTA = 50;

/**
 * Situação de links de formulário pelo id (S2-E02, C3 v3 aditivo): `enviada` (ativo e no
 * prazo), `preenchida` (respondido) ou `expirada` (vencido ou revogado), mais as datas. Sem
 * token e sem respostas. Id de outro tenant não volta. Sem ator: recebe o tenant, como
 * `podeReceberMarketing`.
 *
 * @param {string} tenantId
 * @param {string[]} linkIds
 * @returns {Promise<{ id: string, formulario: { id: string, nome: string }, status: string, expiraEm: Date, respondidoEm: Date | null, revogadoEm: Date | null }[]>}
 */
export async function lerSituacaoDosLinksFormulario(tenantId, linkIds) {
  const tenant = validar(atorSchema.shape.tenantId, tenantId);
  const ids = validar(
    z.array(z.string().uuid('Id de link inválido')).max(LIMITE_DE_LINKS_NA_CONSULTA),
    linkIds,
  );

  await garantirCrmAtivo(tenant);

  return (await buscarSituacaoDosLinks(tenant, ids)).map((linha) => ({
    id: linha.id,
    formulario: { id: linha.formulario_id, nome: linha.formulario_nome },
    status: linha.status,
    expiraEm: linha.expira_em,
    respondidoEm: linha.respondido_em,
    revogadoEm: linha.revogado_em,
  }));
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

// ---------------------------------------------------------------------------
// Campos extraídos da conversa (S1-B06, CRM-02)
// ---------------------------------------------------------------------------

/**
 * @typedef {import('./campos-pelo-bot.service.js').Pendencia} Pendencia
 * @typedef {import('./campos-pelo-bot.service.js').Recusa} Recusa
 * @typedef {import('./campos-pelo-bot.service.js').Negacao} Negacao
 * @typedef {{ gravados: string[], pendencias: Pendencia[], recusados: Recusa[], negacao: Negacao | null }} ResultadoDaExtracao
 */

/**
 * S1-B06 (CRM-02, T3): grava os campos que o Assistente extraiu da conversa, só
 * os liberados ao BOT (coluna BOT da permissão por campo, C2). Só o ator BOT;
 * exige `pessoa.editar`, como `atualizarCamposPessoa`.
 *
 * Gravação parcial: os campos liberados e válidos gravam juntos, numa edição só
 * (um histórico com autoria do Assistente e `detalhes.origem` da extração, um
 * evento no outbox). O resto não grava e volta no resultado:
 * - `pendencias`: campo que o BOT não edita (só vê ou oculto) ou dado que já é
 *   de outra pessoa (duplicidade). Vão para o atendente com o valor extraído:
 *   quem mostra é o atendimento (o CRM não conhece a conversa).
 * - `recusados`: campo que não existe, fora da extração, valor vazio ou de
 *   tipo inválido. Só informam o bot.
 * - `negacao`: o 403 do contrato listando os campos sem permissão (o mesmo
 *   `fields` de `garantirEscritaPermitida`), ou `null`.
 *
 * Pessoa na lixeira ou oculta: 404; anonimizada ou arquivada: 409, sem gravar
 * nada (o aviso ao atendente é do S1-B11).
 *
 * @param {Ator} ator  papel BOT, origem `bot`
 * @param {string} pessoaId
 * @param {Record<string, unknown>} campos  chave → valor, nativos e personalizados juntos
 * @param {{ conversaId?: string, rodadaId?: string, protegerPreenchidos?: boolean }} [origem]
 *   `conversaId` e `rodadaId` vão ao histórico (`detalhes`). `protegerPreenchidos` (S2-AJ03, a
 *   extração a cada turno): campo preenchido só é trocado se quem o escreveu por último foi o
 *   próprio BOT; preenchido por pessoa (ou pelo sistema) vira pendência `campo_preenchido`,
 *   conferido de novo com a pessoa travada; valor igual ao que está não grava
 * @returns {Promise<ResultadoDaExtracao>}
 */
export async function gravarCamposPeloBot(ator, pessoaId, campos, origem) {
  const valido = await validarAtor(ator);

  garantirAtorBot(valido);

  const id = validar(idDaPessoaSchema, pessoaId);
  const entrada = validar(camposExtraidosSchema, campos);
  const { conversaId, rodadaId, protegerPreenchidos } = validar(origemDaExtracaoSchema, origem);

  await exigir(valido, ACOES_CRM.PESSOA_EDITAR);
  await garantirPessoaGravavelPeloBot(valido, id);

  const schema = await obterSchemaDoPapel(valido.tenantId, valido.papel);
  const { liberados, pendencias, recusados } = triarCamposDoBot(schema, entrada);
  const detalhes = {
    origem: ORIGEM_DA_EXTRACAO,
    ...(conversaId ? { conversaId } : {}),
    ...(rodadaId ? { rodadaId } : {}),
  };
  const gravacao = await gravarLiberados(valido, id, {
    campos: liberados,
    schema,
    detalhes,
    proteger: protegerPreenchidos === true,
  });

  return {
    gravados: gravacao.gravados,
    pendencias: [...pendencias, ...gravacao.pendencias],
    recusados: [...recusados, ...gravacao.recusados],
    negacao: negacaoDosCampos(schema, pendencias),
  };
}

/**
 * CFG-05 (S1-G03): os campos que `gravarCamposPeloBot` gravaria hoje, para o dono
 * escolher o que o Assistente coleta. Não exige ação (é metadado, sem dado de
 * pessoa); `podeGravar` diz se a ação `pessoa.editar` está liberada, sem a qual a
 * gravação é recusada. Sem a flag `crm.assistente`, a lista sai vazia.
 *
 * @param {Ator} ator  papel BOT, origem `bot`
 * @returns {Promise<{ campos: ReturnType<typeof camposColetaveisDoBot>, podeGravar: boolean }>}
 */
export async function listarCamposColetaveis(ator) {
  const valido = await validarAtor(ator);

  garantirAtorBot(valido);

  const [schema, podeGravar] = await Promise.all([
    obterSchemaDoPapel(valido.tenantId, valido.papel),
    podeExecutar(valido, ACOES_CRM.PESSOA_EDITAR),
  ]);

  return { campos: camposColetaveisDoBot(schema), podeGravar };
}

/** @param {Ator} ator */
function garantirAtorBot(ator) {
  if (ator.papel === ROLES.BOT && ator.origem === ORIGENS_ATOR.BOT) {
    return;
  }

  throw new AppError({
    statusCode: HTTP_STATUS.FORBIDDEN,
    code: ERROR_CODES.FORBIDDEN,
    message: MENSAGENS_CAMPOS_DO_BOT.SOMENTE_BOT,
  });
}

/**
 * S2-AJ03: os campos que a extração não troca, lendo o valor atual da pessoa e a autoria de cada
 * campo preenchido (o último a escrevê-lo no histórico, ou quem a criou).
 *
 * @param {Ator} ator
 * @param {string} id
 * @param {import('./permissoes.service.js').SchemaDoPapel} schema
 * @param {import('./campos-pelo-bot.service.js').CamposParaGravar} campos
 * @returns {Promise<{ bloqueados: string[], iguais: string[] }>}
 */
async function camposQueNaoTroca(ator, id, schema, campos) {
  const linha = await buscarLeadPorId(ator.tenantId, id);

  if (!linha) {
    return { bloqueados: [], iguais: [] };
  }

  const { customFields, ...nativos } = leadParaApi(linha, schema);
  const atuais = { ...nativos, ...customFields };
  const alvo = (/** @type {string} */ chave) => alvoDaAutoria(schema, campos, chave);
  const chaves = [...Object.keys(campos.nativos), ...Object.keys(campos.customFields)];
  const autores = new Map(
    (await lerAutoresDosCampos(ator.tenantId, id, chaves.map(alvo), ALVO_DA_CRIACAO)).map(
      (linhaDeAutoria) => [linhaDeAutoria.alvo, linhaDeAutoria.autorId],
    ),
  );

  return camposProtegidos({ campos, atuais, autores, botId: ator.usuarioId, alvo });
}

/**
 * Uma edição com todos os liberados. Se a gravação recusar campos que vieram
 * (tipo, opção, duplicidade), tira esses e tenta de novo uma vez; o segundo
 * erro, ou um erro que não aponta campo, sobe para quem chamou.
 *
 * Com `proteger` (S2-AJ03): antes, o preenchido por pessoa vira pendência e o igual sai; dentro
 * da transação, com a pessoa travada, confere de novo (uma pessoa pode ter salvo no meio).
 *
 * @param {Ator} ator
 * @param {string} id
 * @param {{ campos: import('./campos-pelo-bot.service.js').CamposParaGravar, schema: import('./permissoes.service.js').SchemaDoPapel, detalhes: Record<string, unknown>, proteger?: boolean }} pedido
 * @returns {Promise<{ gravados: string[], pendencias: Pendencia[], recusados: Recusa[] }>}
 */
async function gravarLiberados(ator, id, { campos, schema, detalhes, proteger = false }) {
  /** @param {import('./campos-pelo-bot.service.js').CamposParaGravar} aGravar */
  const conferir = async (aGravar) => {
    if (!proteger) {
      return;
    }

    const { bloqueados } = await camposQueNaoTroca(ator, id, schema, aGravar);

    if (bloqueados.length > 0) {
      throw erroDeCampoPreenchido(bloqueados);
    }
  };
  /** @param {import('./campos-pelo-bot.service.js').CamposParaGravar} aGravar */
  const gravar = async (aGravar) => {
    const { nativos, customFields } = aGravar;
    const temPersonalizado = Object.keys(customFields).length > 0;

    await atualizarLeadExistente(
      ator.tenantId,
      id,
      { ...nativos, ...(temPersonalizado ? { customFields } : {}) },
      ator.usuarioId,
      { papel: ator.papel, transacao: { conferir: () => conferir(aGravar), detalhes } },
    );

    return [...Object.keys(nativos), ...Object.keys(customFields)];
  };
  const protegidos = proteger
    ? await camposQueNaoTroca(ator, id, schema, campos)
    : { bloqueados: [], iguais: [] };
  const preenchidos = pendenciasDePreenchidos(schema, campos, protegidos.bloqueados);
  // `null` quando nenhum campo passou na triagem (ou todos estão protegidos): nada a gravar.
  const liberados = semAsChaves(campos, [...protegidos.bloqueados, ...protegidos.iguais]);

  if (!liberados) {
    return { gravados: [], pendencias: preenchidos, recusados: [] };
  }

  try {
    return { gravados: await gravar(liberados), pendencias: preenchidos, recusados: [] };
  } catch (erro) {
    const recusa = recusaDaGravacao(erro, liberados, schema);

    if (!recusa) {
      throw erro;
    }

    const culpados = [...recusa.pendencias, ...recusa.recusados].map((item) => item.chave);
    const restante = semAsChaves(liberados, culpados);

    return {
      gravados: restante ? await gravar(restante) : [],
      pendencias: [...preenchidos, ...recusa.pendencias],
      recusados: recusa.recusados,
    };
  }
}

/**
 * @typedef {{ chave: string, rotulo: string, tipo: string | null,
 *   opcoes: { chave: string, rotulo: string }[] | null }} CampoDaExtracao
 */

/**
 * S1-C04 (ENT-14): os campos que o Assistente pode propor a partir da conversa, ou seja,
 * os que `gravarCamposPeloBot` grava sem virar pendência: liberados para **editar** na
 * coluna BOT (C2), fora das chaves com função própria e dos tipos sem valor de conversa
 * (`TIPOS_FORA_DA_PROPOSTA`). Sem `pessoa.editar` (ou sem `crm.assistente`), lista vazia:
 * nada é proposto. Só o ator BOT. A gravação confere tudo de novo.
 *
 * @param {Ator} ator  papel BOT, origem `bot`
 * @returns {Promise<{ campos: CampoDaExtracao[] }>}
 */
export async function listarCamposDaExtracao(ator) {
  const valido = await validarAtor(ator);

  garantirAtorBot(valido);

  if (!(await podeExecutar(valido, ACOES_CRM.PESSOA_EDITAR))) {
    return { campos: [] };
  }

  const schema = await obterSchemaDoPapel(valido.tenantId, valido.papel);
  const propostos = schema.campos.filter(
    (campo) =>
      coletavelPeloBot(schema, campo) &&
      campo.acesso === ACESSOS_CAMPO.EDITAR &&
      !TIPOS_FORA_DA_PROPOSTA.includes(campo.tipo),
  );

  return { campos: propostos.map(campoDaExtracao) };
}

/**
 * Opção de lista só se ativa e aceita na gravação (`opcoes` são as chaves ativas).
 *
 * @param {Record<string, any>} campo
 * @returns {CampoDaExtracao}
 */
function campoDaExtracao(campo) {
  const aceitas = Array.isArray(campo.opcoes) ? campo.opcoes : null;
  const rotuloDa = (chave) =>
    campo.opcoesLista?.find((opcao) => opcao.key === chave)?.label ?? chave;

  return {
    chave: campo.chave,
    rotulo: campo.label ?? campo.chave,
    tipo: campo.tipo ?? null,
    opcoes: aceitas ? aceitas.map((chave) => ({ chave, rotulo: rotuloDa(chave) })) : null,
  };
}

// ---------------------------------------------------------------------------
// Destino da oportunidade e segunda venda (S1-B07, CRM-03)
// ---------------------------------------------------------------------------

/**
 * O pipeline e a etapa que o dono escolheu para a ação do bot. `null` quando o
 * dono não configurou, quando o pipeline foi apagado, está inativo ou oculto
 * ao papel do ator (D4), ou quando a etapa deixou de existir, está inativa ou
 * não é aberta. Não exige ação além do CRM ativo.
 *
 * @param {Ator} ator
 * @param {{ acao: string }} entrada
 * @returns {Promise<{ acao: string, pipelineId: string, statusKey: string } | null>}
 */
export async function obterDestinoOportunidade(ator, entrada) {
  const { tenantId, papel } = await validarAtor(ator);
  const { acao } = validar(obterDestinoSchema, entrada);
  const { destino } = await resolverDestino(tenantId, acao, papel);

  return destino;
}

/**
 * A regra de segunda venda num passo só (C3 v2, D-C3-3). Exige
 * `oportunidade.criar`. Sem destino válido: 409 com `details.motivo =
 * 'destino_nao_configurado'` (e `details.causa`). A pessoa tem oportunidade
 * aberta no pipeline de destino: atualiza essa (`criada: false`); senão cria
 * no pipeline e na etapa do destino. Tudo sob a trava por (tenant, pessoa,
 * pipeline): duas rodadas do bot ao mesmo tempo não criam duas.
 *
 * @param {Ator} ator
 * @param {string} pessoaId
 * @param {{ acao: string, titulo?: string | null, valor?: number | null }} entrada
 * @returns {Promise<{ oportunidade: ResumoDaOportunidade, criada: boolean, conflito: boolean, avisos: unknown[] }>}
 */
export async function registrarOportunidadeDaAcao(ator, pessoaId, entrada) {
  const valido = await validarAtor(ator);
  const id = validar(idDaPessoaSchema, pessoaId);
  const { acao, titulo, valor } = validar(registrarOportunidadeDaAcaoSchema, entrada);

  await exigir(valido, ACOES_CRM.OPORTUNIDADE_CRIAR);

  const { destino, causa } = await resolverDestino(valido.tenantId, acao, valido.papel);

  if (!destino) {
    throw destinoNaoConfigurado(acao, causa);
  }

  await garantirPessoaGravavelPeloBot(valido, id);

  const resultado = await comTravaDaSegundaVenda(
    valido.tenantId,
    { pessoaId: id, pipelineId: destino.pipelineId },
    () => criarOuAtualizarDaAcao(valido, id, destino, { titulo, valor }),
  );

  if (!resultado.travado) {
    throw erroDeConflito('oportunidade', MENSAGENS_DESTINO_OPORTUNIDADE.SEGUNDA_VENDA_OCUPADA);
  }

  return resultado.valor;
}

/**
 * @param {string} acao
 * @param {string} causa
 */
function destinoNaoConfigurado(acao, causa) {
  const mensagem = MENSAGENS_DESTINO_OPORTUNIDADE.DESTINO_NAO_CONFIGURADO;

  return new AppError({
    statusCode: HTTP_STATUS.CONFLICT,
    code: ERROR_CODES.RESOURCE_CONFLICT,
    message: mensagem,
    fields: { acao: [mensagem] },
    details: { motivo: MOTIVO_DESTINO_NAO_CONFIGURADO, causa, acao },
  });
}

/**
 * O que roda com a trava: a busca da aberta e a criação ou a atualização.
 *
 * @param {Ator} ator
 * @param {string} pessoaId
 * @param {{ pipelineId: string, statusKey: string }} destino
 * @param {{ titulo?: string | null, valor?: number | null }} dados
 */
async function criarOuAtualizarDaAcao(ator, pessoaId, destino, dados) {
  const { tenantId, usuarioId, papel } = ator;
  const aberta = await buscarOportunidadeAbertaNoPipeline(tenantId, pessoaId, destino.pipelineId);

  if (aberta) {
    return atualizarAbertaDaAcao(ator, pessoaId, aberta, destino, dados);
  }

  const criada = await criarOportunidadeDoLead(
    tenantId,
    pessoaId,
    {
      pipelineId: destino.pipelineId,
      status: destino.statusKey,
      titulo: dados.titulo,
      valor: dados.valor,
    },
    usuarioId,
    { papel },
  );

  return { oportunidade: resumoDaOportunidade(criada), criada: true, conflito: false, avisos: [] };
}

/**
 * D-C3-3: preenche título e valor só se estiverem vazios; move para a etapa do
 * destino só para frente na ordem do pipeline (a etapa do destino é sempre
 * aberta: nunca ganho nem perdido). Cada gravação passa pelo
 * `oportunidades.service`, com histórico e autoria do ator.
 *
 * Nada é sobrescrito em corrida: o preenchimento leva a versão lida (outra
 * edição no meio = 409, que vira `conflito: true` sem gravar), e o movimento
 * confere, com a oportunidade travada, que a etapa ainda é a lida. Sem
 * `oportunidade.mover`, não move e avisa (`ETAPA_NAO_MOVIDA`).
 *
 * @param {Ator} ator
 * @param {string} pessoaId
 * @param {{ id: string, status: string, title: string | null, amount: unknown, updated_at: Date }} aberta
 * @param {{ pipelineId: string, statusKey: string }} destino
 * @param {{ titulo?: string | null, valor?: number | null }} dados
 */
async function atualizarAbertaDaAcao(ator, pessoaId, aberta, destino, dados) {
  const { tenantId, usuarioId, papel } = ator;
  const preencher = camposVaziosAPreencher(aberta, dados);
  const avisos = [];
  let conflito = false;

  if (Object.keys(preencher).length > 0) {
    conflito = await conflitoSemGravar(() =>
      editarOportunidade(
        tenantId,
        aberta.id,
        { ...preencher, expectedUpdatedAt: new Date(aberta.updated_at).toISOString() },
        usuarioId,
        { papel },
      ),
    );
  }

  if (await etapaAFrente(tenantId, aberta, destino)) {
    if (await podeExecutar(ator, ACOES_CRM.OPORTUNIDADE_MOVER)) {
      let movida = null;
      const mudou = await conflitoSemGravar(async () => {
        movida = await mudarStatusDaOportunidade(
          tenantId,
          aberta.id,
          { status: destino.statusKey },
          usuarioId,
          { papel, statusEsperado: aberta.status },
        );
      });

      conflito = conflito || mudou;
      avisos.push(...(movida?.avisos ?? []));
    } else {
      avisos.push({
        codigo: AVISOS_SEGUNDA_VENDA.ETAPA_NAO_MOVIDA,
        acao: ACOES_CRM.OPORTUNIDADE_MOVER,
      });
    }
  }

  const atual = (await listarOportunidadesDaPessoa(tenantId, pessoaId, { papel })).find(
    (oportunidade) => oportunidade.id === aberta.id,
  );

  if (!atual) {
    throw erroNaoEncontrado('Negócio não encontrado');
  }

  return { oportunidade: resumoDaOportunidade(atual), criada: false, conflito, avisos };
}

/**
 * Título e valor que a ação traz e a oportunidade aberta ainda não tem.
 *
 * @param {{ title: string | null, amount: unknown }} aberta
 * @param {{ titulo?: string | null, valor?: number | null }} dados
 * @returns {{ titulo?: string, valor?: number }}
 */
function camposVaziosAPreencher(aberta, { titulo, valor }) {
  return {
    ...(titulo && !aberta.title?.trim() ? { titulo } : {}),
    ...(valor !== null && valor !== undefined && aberta.amount === null ? { valor } : {}),
  };
}

/**
 * A etapa do destino vem depois da atual na ordem do pipeline? Etapa atual que
 * não está na lista: não move.
 *
 * @param {string} tenantId
 * @param {{ status: string }} aberta
 * @param {{ pipelineId: string, statusKey: string }} destino
 */
async function etapaAFrente(tenantId, aberta, destino) {
  const opcoes = await buscarStatusDoPipeline(tenantId, destino.pipelineId);
  const atual = opcoes.findIndex((opcao) => opcao.key === aberta.status);
  const alvo = opcoes.findIndex((opcao) => opcao.key === destino.statusKey);

  return atual >= PRIMEIRA && alvo > atual;
}

/**
 * Roda a gravação; o 409 de "outra pessoa mexeu" (versão velha na edição ou
 * etapa mudada no movimento) vira `true`, sem gravar. Outro erro sobe.
 *
 * @param {() => Promise<unknown>} gravar
 * @returns {Promise<boolean>}
 */
async function conflitoSemGravar(gravar) {
  try {
    await gravar();

    return false;
  } catch (erro) {
    const details = /** @type {Record<string, unknown> | undefined} */ (
      erro instanceof AppError ? erro.details : undefined
    );
    const outraPessoaMexeu =
      erro instanceof AppError &&
      erro.code === ERROR_CODES.RESOURCE_CONFLICT &&
      (details?.motivo === MOTIVO_STATUS_MUDOU || details?.atual !== undefined);

    if (outraPessoaMexeu) {
      return true;
    }

    throw erro;
  }
}

// ---------------------------------------------------------------------------
// Contexto da venda na lista do inbox (S1-E08)
// ---------------------------------------------------------------------------

/**
 * S1-E08: a oportunidade aberta mais recente de cada pessoa, para a linha do inbox. Uma
 * consulta para a lista toda (até `IDS_MAXIMO` pessoas), sem N+1. Só a equipe (como a busca para
 * vínculo). Quem não lê pessoas (`pessoa.ler`) recebe `null` para todas, sem erro; o mesmo vale
 * para o papel que não vê o campo Status, e o valor sai `null` se o papel não lê o campo Valor.
 * Pipeline oculto ao papel (D4), lixeira e arquivo ficam de fora. Pessoa sem oportunidade
 * aberta (ou fora da lista) sai `null`. `etapaId` é a chave do status, a mesma que
 * `PATCH /crm/oportunidades/:id/status` recebe.
 *
 * @param {Ator} ator
 * @param {string[]} pessoaIds
 * @returns {Promise<Record<string, { oportunidadeId: string, pipelineId: string, pipelineNome: string, etapaId: string, etapaNome: string, valor: number | null, moeda: string } | null>>}
 */
export async function resumirOportunidadesAbertas(ator, pessoaIds) {
  const valido = await validarAtor(ator);
  const { tenantId, papel } = valido;
  const ids = [...new Set(validar(resumirOportunidadesSchema, pessoaIds))];

  if (valido.origem !== ORIGENS_ATOR.USUARIO || !PAPEIS_DA_EQUIPE.includes(papel)) {
    throw new AppError({
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: ERROR_CODES.FORBIDDEN,
      message: MENSAGENS_API_PUBLICA.SOMENTE_EQUIPE_VINCULA,
    });
  }

  /** @type {Record<string, any>} */
  const resumos = Object.fromEntries(ids.map((id) => [id, null]));

  if (ids.length === 0) {
    return resumos;
  }

  try {
    await exigir(valido, ACOES_CRM.PESSOA_LER);
  } catch (erro) {
    if (erro instanceof AppError && erro.statusCode === HTTP_STATUS.FORBIDDEN) {
      return resumos;
    }

    throw erro;
  }

  const [schema, ocultos] = await Promise.all([
    obterSchemaDoPapel(tenantId, papel),
    pipelinesOcultos(tenantId, papel),
  ]);
  const linhas = await buscarOportunidadesAbertasDasPessoas(tenantId, ids, ocultos);

  for (const linha of linhas) {
    const oportunidade = oportunidadeParaOPapel(linha, schema);

    if (oportunidade.status === undefined) {
      continue;
    }

    resumos[linha.lead_id] = {
      oportunidadeId: oportunidade.id,
      pipelineId: oportunidade.pipelineId,
      pipelineNome: linha.pipeline_nome,
      etapaId: oportunidade.status,
      etapaNome: linha.etapa_nome ?? oportunidade.status,
      valor: oportunidade.valor ?? null,
      moeda: MOEDA_DA_OPORTUNIDADE,
    };
  }

  return resumos;
}
