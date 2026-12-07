/**
 * @file Serviço dos templates do WhatsApp (S1-F01, C10): cadastro de rascunho, edição, exclusão e
 * envio para aprovação da Meta pelo adaptador de canal (C9).
 */
import {
  AppError,
  erroDeConflito,
  erroDeValidacao,
  erroNaoEncontrado,
} from '#core/errors/app-error.js';
import { buscarCanal } from '#modules/nucleo/atendimento/adapters/canais-cadastro.repository.js';
import { obterAdaptador } from '#modules/nucleo/atendimento/canais/adaptadores.js';
import { ErroDoCanal } from '#modules/nucleo/atendimento/canais/erro-do-canal.js';
import { SQLSTATE_UNICIDADE } from '#modules/nucleo/atendimento/constants.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  atualizarTemplate,
  buscarTemplate,
  excluirRascunho,
  inserirTemplate,
  listarTemplates,
  reservarEnvio,
} from '../adapters/templates.repository.js';
import {
  BOTAO_NA_META,
  CATEGORIA_NA_META,
  ENVIO_TRAVADO_APOS_MS,
  ESTADO_DO_STATUS_NA_CRIACAO,
  ESTADOS_DO_TEMPLATE,
  ESTADOS_EDITAVEIS,
} from '../constants.js';
import { decidirDoErroDaMeta } from '../erro-da-meta.js';
import { componentesDaMeta, montarPayloadDaMeta } from '../payload-da-meta.js';
import { validarParaEnvio } from '../validacao.js';
import { resolverVariaveis, temVariavelNomeada } from '../variaveis.js';
import { listarCamposDoTemplate } from './campos.service.js';

/**
 * SERVICE: regras de negócio dos templates. O token e a chamada à Meta ficam no adaptador de
 * canal (`criarTemplate`); aqui só entram códigos, nunca texto da Meta. Nada vai para log.
 *
 * O status que a Meta manda depois chega pelo webhook e é aplicado por `status.service.js`.
 */

const MENSAGEM_NAO_ENCONTRADO = 'Template não encontrado';
const MENSAGEM_NOME_REPETIDO = 'Já existe um template com este nome e idioma neste canal.';
const MENSAGEM_NAO_EDITAVEL = 'Só é possível editar template em rascunho ou rejeitado.';
const MENSAGEM_FORA_DO_AR = 'Não foi possível falar com a Meta agora. Tente de novo em instantes.';
const MENSAGEM_SEM_WABA = 'Informe o identificador da conta (WABA) no canal para usar templates.';
const MOTIVO_RECUSA_IMEDIATA = 'A Meta recusou o template na análise.';

const CATEGORIA_DA_META = Object.freeze(
  Object.fromEntries(Object.entries(CATEGORIA_NA_META).map(([nosso, meta]) => [meta, nosso])),
);

/** @param {unknown} erro */
function violouUnicidade(erro) {
  const e = /** @type {{ code?: string, message?: string, meta?: { code?: string } } | null} */ (
    erro
  );

  return (
    e?.code === 'P2002' ||
    e?.meta?.code === SQLSTATE_UNICIDADE ||
    String(e?.message ?? '').includes(SQLSTATE_UNICIDADE)
  );
}

/**
 * @template T
 * @param {() => Promise<T>} gravar
 * @returns {Promise<T>}
 */
async function gravarSemRepetirNome(gravar) {
  try {
    return await gravar();
  } catch (erro) {
    if (!(erro instanceof AppError) && violouUnicidade(erro)) {
      throw erroDeConflito('nome', MENSAGEM_NOME_REPETIDO);
    }

    throw erro;
  }
}

/**
 * Botões com o `indice` (posição na Meta) e o `subType` do envio (C9): quem envia monta o
 * componente `button` sem fixar `url`.
 *
 * @param {import('../validacao.js').BotaoDoTemplate[]} botoes
 */
function botoesParaResposta(botoes) {
  return botoes.map((botao, indice) => ({
    ...botao,
    indice,
    subType: BOTAO_NA_META[botao.tipo]?.subType ?? null,
  }));
}

/** @param {import('../adapters/templates.repository.js').TemplateDoCanal} t */
function paraResposta(t) {
  return {
    id: t.id,
    canalId: t.canalId,
    nome: t.nome,
    idioma: t.idioma,
    categoria: t.categoria,
    cabecalho: t.cabecalho,
    corpo: t.corpo,
    rodape: t.rodape,
    variaveis: t.variaveis,
    botoes: botoesParaResposta(t.botoes),
    estado: t.estado,
    motivoRejeicao: t.motivoRejeicao,
    erroCodigo: t.erroCodigo,
    metaTemplateId: t.metaTemplateId,
    enviadoEm: t.enviadoEm ? t.enviadoEm.toISOString() : null,
    criadoEm: t.criadoEm.toISOString(),
    atualizadoEm: t.atualizadoEm.toISOString(),
  };
}

/**
 * @param {string} tenantId
 * @param {string} templateId
 */
async function lerOuFalhar(tenantId, templateId) {
  const template = await buscarTemplate(tenantId, templateId);

  if (!template) {
    throw erroNaoEncontrado(MENSAGEM_NAO_ENCONTRADO);
  }

  return template;
}

/**
 * @param {string} tenantId
 * @param {{ canalId?: string, estado?: string }} [filtros]
 */
export async function listarTemplatesDoTenant(tenantId, filtros) {
  return (await listarTemplates(tenantId, filtros)).map(paraResposta);
}

/**
 * @param {string} tenantId
 * @param {string} templateId
 */
export async function lerTemplate(tenantId, templateId) {
  return paraResposta(await lerOuFalhar(tenantId, templateId));
}

/**
 * Variáveis do CRM (S1-F03): converte `{{campo}}` nas posições da Meta e recusa (400) campo que o
 * BOT não lê. Pedido sem variável de campo passa como veio, sem consultar o CRM.
 *
 * @template {Record<string, any>} T
 * @param {string} tenantId
 * @param {T} pedido
 * @param {{ corpo?: string, variaveis?: any[] }} [atual]
 * @returns {Promise<T>}
 */
async function comVariaveisDoCrm(tenantId, pedido, atual = {}) {
  if (pedido.corpo === undefined && pedido.variaveis === undefined) {
    return pedido;
  }

  const corpo = pedido.corpo ?? atual.corpo ?? '';
  const variaveis = pedido.variaveis ?? atual.variaveis ?? [];
  const usaCampo =
    temVariavelNomeada(corpo) || variaveis.some((variavel) => variavel.campo !== undefined);

  if (!usaCampo && variaveis.every((variavel) => variavel.posicao)) {
    return pedido;
  }

  const campos = await listarCamposDoTemplate(tenantId);
  const resolvido = resolverVariaveis({ corpo, variaveis, campos });

  if (resolvido.problemas.length > 0) {
    throw erroDeProblemas(resolvido.problemas, 'Revise as variáveis do texto.');
  }

  return { ...pedido, corpo: resolvido.corpo, variaveis: resolvido.variaveis };
}

/**
 * Nasce `rascunho`. O canal é do tenant (RLS) ou 404.
 *
 * @param {string} tenantId
 * @param {string} usuarioId
 * @param {Parameters<typeof inserirTemplate>[2]} dados
 */
export async function criarRascunho(tenantId, usuarioId, dados) {
  if (!(await buscarCanal(tenantId, dados.canalId))) {
    throw erroNaoEncontrado('Canal não encontrado');
  }

  const resolvidos = await comVariaveisDoCrm(tenantId, dados);
  const template = await gravarSemRepetirNome(() =>
    inserirTemplate(tenantId, usuarioId, resolvidos),
  );

  return paraResposta(template);
}

/**
 * Edita rascunho ou rejeitado. Editar um rejeitado volta para rascunho (limpa o motivo) e
 * deixa reenviar. Com id da Meta, nome e idioma não mudam (a Meta não deixa).
 *
 * @param {string} tenantId
 * @param {string} templateId
 * @param {Record<string, unknown>} mudancas
 */
export async function editarRascunho(tenantId, templateId, mudancas) {
  const atual = await lerOuFalhar(tenantId, templateId);

  if (!ESTADOS_EDITAVEIS.includes(atual.estado)) {
    throw erroDeConflito('estado', MENSAGEM_NAO_EDITAVEL);
  }

  const mudaNomeOuIdioma =
    (mudancas.nome !== undefined && mudancas.nome !== atual.nome) ||
    (mudancas.idioma !== undefined && mudancas.idioma !== atual.idioma);

  if (atual.metaTemplateId && mudaNomeOuIdioma) {
    throw erroDeValidacao('nome', 'Template já enviado à Meta: nome e idioma não mudam.');
  }

  const resolvidas = await comVariaveisDoCrm(tenantId, mudancas, atual);
  const atualizado = await gravarSemRepetirNome(() =>
    atualizarTemplate(
      tenantId,
      templateId,
      { ...resolvidas, estado: ESTADOS_DO_TEMPLATE.RASCUNHO, motivoRejeicao: null },
      ESTADOS_EDITAVEIS,
    ),
  );

  if (!atualizado) {
    throw erroDeConflito('estado', MENSAGEM_NAO_EDITAVEL);
  }

  return paraResposta(atualizado);
}

/**
 * Exclui só rascunho que nunca foi para a Meta.
 *
 * @param {string} tenantId
 * @param {string} templateId
 */
export async function excluirRascunhoDoTenant(tenantId, templateId) {
  const atual = await lerOuFalhar(tenantId, templateId);

  if (atual.estado !== ESTADOS_DO_TEMPLATE.RASCUNHO || atual.metaTemplateId) {
    throw erroDeConflito('estado', 'Só é possível excluir rascunho que não foi enviado à Meta.');
  }

  if (!(await excluirRascunho(tenantId, templateId))) {
    throw erroDeConflito('estado', 'Só é possível excluir rascunho que não foi enviado à Meta.');
  }

  return { id: templateId };
}

/**
 * @param {import('../validacao.js').Problema[]} problemas
 * @param {string} [mensagemGeral]
 */
function erroDeProblemas(
  problemas,
  mensagemGeral = 'O template não está pronto para a Meta. Corrija os campos indicados.',
) {
  /** @type {Record<string, string[]>} */
  const fields = {};

  for (const { campo, mensagem } of problemas) {
    (fields[campo] ??= []).push(mensagem);
  }

  return new AppError({
    statusCode: HTTP_STATUS.BAD_REQUEST,
    code: ERROR_CODES.VALIDATION_ERROR,
    message: mensagemGeral,
    fields,
  });
}

const erroForaDoAr = () =>
  new AppError({
    statusCode: HTTP_STATUS.SERVICE_UNAVAILABLE,
    code: ERROR_CODES.EXTERNAL_SERVICE_UNAVAILABLE,
    message: MENSAGEM_FORA_DO_AR,
  });

/**
 * O que a Meta devolveu → estado, id e categoria (a da Meta é a que vale).
 *
 * @param {{ metaTemplateId: string, status: string | null, categoria: string | null }} resposta
 */
function mudancasDoSucesso({ metaTemplateId, status, categoria }) {
  const estado =
    ESTADO_DO_STATUS_NA_CRIACAO[/** @type {keyof typeof ESTADO_DO_STATUS_NA_CRIACAO} */ (status)] ??
    ESTADOS_DO_TEMPLATE.EM_APROVACAO;
  const categoriaDaMeta = categoria ? CATEGORIA_DA_META[categoria] : undefined;

  return {
    estado,
    metaTemplateId,
    motivoRejeicao: estado === ESTADOS_DO_TEMPLATE.REJEITADO ? MOTIVO_RECUSA_IMEDIATA : null,
    erroCodigo: null,
    erroExterno: null,
    ...(categoriaDaMeta ? { categoria: categoriaDaMeta } : {}),
  };
}

/**
 * Erro do adaptador: recusa de conteúdo → `rejeitado` com motivo e 400; o resto (rede, token,
 * conta, Meta fora) devolve o template ao estado anterior, guarda só o código e dá 503.
 *
 * @param {unknown} erro
 * @param {import('../adapters/templates.repository.js').TemplateDoCanal} anterior
 * @param {string} tenantId
 */
async function tratarErroDaMeta(erro, anterior, tenantId) {
  if (!(erro instanceof ErroDoCanal)) {
    await atualizarTemplate(tenantId, anterior.id, { estado: anterior.estado });

    throw erro;
  }

  const decisao = decidirDoErroDaMeta(erro);

  if (!decisao.rejeitar) {
    await atualizarTemplate(tenantId, anterior.id, {
      estado: anterior.estado,
      erroCodigo: decisao.erroCodigo,
      erroExterno: decisao.erroExterno,
    });

    throw erroForaDoAr();
  }

  await atualizarTemplate(tenantId, anterior.id, {
    estado: ESTADOS_DO_TEMPLATE.REJEITADO,
    motivoRejeicao: decisao.motivo,
    erroCodigo: decisao.erroCodigo,
    erroExterno: decisao.erroExterno,
  });

  throw new AppError({
    statusCode: HTTP_STATUS.BAD_REQUEST,
    code: ERROR_CODES.VALIDATION_ERROR,
    message: decisao.motivo,
    details: {
      templateId: anterior.id,
      estado: ESTADOS_DO_TEMPLATE.REJEITADO,
      motivo: decisao.motivo,
      codigo: decisao.erroCodigo,
    },
  });
}

/**
 * Envia o template à Meta (`POST /{waba_id}/message_templates`) pelo adaptador do canal. Valida
 * tudo antes; reserva o envio (só uma chamada passa); grava id e estado, ou o motivo do erro.
 *
 * @param {string} tenantId
 * @param {string} templateId
 */
export async function enviarParaAprovacao(tenantId, templateId) {
  const atual = await lerOuFalhar(tenantId, templateId);

  if (
    !ESTADOS_EDITAVEIS.includes(atual.estado) &&
    !(atual.estado === ESTADOS_DO_TEMPLATE.EM_APROVACAO && !atual.metaTemplateId)
  ) {
    throw erroDeConflito('estado', 'Este template já foi enviado à Meta.');
  }

  const problemas = validarParaEnvio(atual);

  if (atual.variaveis.some((variavel) => variavel.campo)) {
    const campos = await listarCamposDoTemplate(tenantId);

    problemas.push(
      ...resolverVariaveis({ corpo: atual.corpo, variaveis: atual.variaveis, campos }).problemas,
    );
  }

  if (problemas.length > 0) {
    throw erroDeProblemas(problemas);
  }

  const canal = await buscarCanal(tenantId, atual.canalId);

  if (!canal) {
    throw erroNaoEncontrado('Canal não encontrado');
  }

  if (!canal.wabaId) {
    throw new AppError({
      statusCode: HTTP_STATUS.SERVICE_UNAVAILABLE,
      code: ERROR_CODES.EXTERNAL_SERVICE_UNAVAILABLE,
      message: MENSAGEM_SEM_WABA,
    });
  }

  const adaptador = obterAdaptador(canal.tipo);

  if (typeof adaptador.criarTemplate !== 'function') {
    throw erroForaDoAr();
  }

  const reservado = await reservarEnvio(tenantId, templateId, ENVIO_TRAVADO_APOS_MS);

  if (!reservado) {
    throw erroDeConflito('estado', 'Este template já está sendo enviado à Meta.');
  }

  try {
    const resposta = await adaptador.criarTemplate({
      tenantId,
      canalId: atual.canalId,
      metaTemplateId: atual.metaTemplateId,
      template: atual.metaTemplateId ? componentesDaMeta(atual) : montarPayloadDaMeta(atual),
    });
    // Só sobre a reserva: se o webhook de status (S1-F02) chegou antes, o estado dele fica.
    const gravado =
      (await atualizarTemplate(tenantId, templateId, mudancasDoSucesso(resposta), [
        ESTADOS_DO_TEMPLATE.EM_APROVACAO,
      ])) ?? (await buscarTemplate(tenantId, templateId));

    return paraResposta(/** @type {NonNullable<typeof gravado>} */ (gravado));
  } catch (erro) {
    return tratarErroDaMeta(erro, atual, tenantId);
  }
}
