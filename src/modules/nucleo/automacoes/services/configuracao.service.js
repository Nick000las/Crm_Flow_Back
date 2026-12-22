/**
 * @file A configuração dos gatilhos de etapa (S2-F01, C15 v1), na tela do funil: ler (com as
 * etapas do funil e os templates aprovados para escolher) e gravar os gatilhos de UM funil,
 * conferindo funil, etapa, template e responsável. A regra fica na chave `automacoes.gatilhos`
 * (S2-A18: versão, autor, data, histórico e restauração).
 * @layer service
 */
import {
  obterConfiguracao,
  salvarConfiguracao,
} from '#core/configuracao-tenant/configuracao-tenant.service.js';
import { AppError } from '#core/errors/app-error.js';
import { obterApiPublica } from '#core/registry/modules.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { listarIdsDaEquipe } from '../adapters/execucoes.repository.js';
import {
  AUTONOMIAS,
  CHAVE_DOS_GATILHOS,
  DEPENDENCIAS,
  LIMITES,
  MENSAGENS,
  PREFIXO_DO_LOG,
  TEMPO,
  TRAVAS,
  VARREDURA,
} from '../constants.js';
import { configuracaoSchema, listaDeGatilhosSchema } from '../schemas/gatilhos.schema.js';
import { configuracaoDoValor, errosDosGatilhos, trocarGatilhosDoFunil } from './regras.js';

/** @typedef {import('./regras.js').Gatilho} Gatilho */

/** @param {string} chave */
const api = (chave) => /** @type {any} */ (obterApiPublica(chave));

/**
 * Os funis ativos com as etapas (CRM). Sem CRM: nenhum.
 *
 * @param {string} tenantId
 * @returns {Promise<{ id: string, nome: string, tipo: string, etapas: { chave: string, nome: string, categoria: string }[] }[]>}
 */
async function funisDoTenant(tenantId) {
  const { funis } = await api(DEPENDENCIAS.CRM).listarEtapasDosFunis(tenantId);

  return funis;
}

/**
 * Os templates que uma automação pode mandar (atendimento). Sem atendimento: nenhum (a tela
 * mostra só "criar tarefa").
 *
 * @param {string} tenantId
 */
async function templatesDoTenant(tenantId) {
  try {
    return await api(DEPENDENCIAS.ATENDIMENTO).listarTemplatesParaAutomacao(tenantId);
  } catch (erro) {
    console.warn(
      `${PREFIXO_DO_LOG} templates não lidos (tenant ${tenantId}): ${/** @type {any} */ (erro)?.code ?? 'erro'}`,
    );

    return [];
  }
}

/** Os campos de data que o gatilho por data aceita (CRM). @param {string} tenantId */
function camposDeDataDoTenant(tenantId) {
  return api(DEPENDENCIAS.CRM).listarCamposDeData(tenantId);
}

/**
 * GET: os gatilhos (de um funil, ou todos), o limite de mensagens por pessoa, a versão (trava
 * otimista do PUT) e o que a tela oferece: funis com etapas, templates aprovados e as travas.
 *
 * @param {string} tenantId
 * @param {{ pipelineId?: string }} [filtro]
 */
export async function obterGatilhos(tenantId, { pipelineId } = {}) {
  const [configuracao, funis, templates, camposDeData] = await Promise.all([
    obterConfiguracao(tenantId, CHAVE_DOS_GATILHOS),
    funisDoTenant(tenantId),
    templatesDoTenant(tenantId),
    camposDeDataDoTenant(tenantId),
  ]);
  const valor = configuracaoDoValor(configuracao.valor);

  return {
    gatilhos: pipelineId
      ? valor.gatilhos.filter((gatilho) => gatilho.pipelineId === pipelineId)
      : valor.gatilhos,
    mensagensPorPessoaPorDia: valor.mensagensPorPessoaPorDia,
    versao: configuracao.versao,
    atualizadoEm: configuracao.atualizadoEm,
    atualizadoPor: configuracao.atualizadoPor,
    opcoes: {
      funis,
      camposDeData,
      templates: templates.map(({ id, nome, idioma, categoria, corpo }) => ({
        id,
        nome,
        idioma,
        categoria,
        corpo,
      })),
      autonomias: Object.values(AUTONOMIAS),
      travas: {
        mensagensPorPessoaTeto: TRAVAS.MENSAGENS_POR_PESSOA_TETO,
        lacoMinutos: TRAVAS.LACO_MS / TEMPO.MS_POR_MINUTO,
        aprovacaoHoras: TRAVAS.APROVACAO_MS / TEMPO.MS_POR_HORA,
        // S2-F02/F03: os limites da espera e dos follow-ups (a tela valida com eles).
        esperaDoGanhoMaximaHoras: LIMITES.ESPERA_DO_GANHO_MAXIMA_HORAS,
        silencioMinimoHoras: LIMITES.SILENCIO_MINIMO_HORAS,
        silencioMaximoHoras: LIMITES.SILENCIO_MAXIMO_HORAS,
        followUpsPadrao: LIMITES.FOLLOW_UPS_PADRAO,
        followUpsTeto: LIMITES.FOLLOW_UPS_TETO,
        reativacoesPorDia: VARREDURA.REATIVACOES_POR_DIA,
      },
    },
  };
}

/** @param {Record<string, string[]>} fields */
function erroDosCampos(fields) {
  return new AppError({
    statusCode: HTTP_STATUS.BAD_REQUEST,
    code: ERROR_CODES.VALIDATION_ERROR,
    message: MENSAGENS.REVISAR,
    fields,
  });
}

/** @param {import('zod').ZodError} erro @param {string} prefixo */
function camposDoZod(erro, prefixo) {
  return Object.fromEntries(
    erro.issues.map((issue) => [[prefixo, ...issue.path].join('.'), [issue.message]]),
  );
}

/**
 * PUT: troca os gatilhos de UM funil (os dos outros ficam). Só DONO (a rota confere). Confere o
 * formato, a etapa (do funil, ativa), o template (aprovado) e o responsável (equipe ativa) antes
 * de gravar a versão nova.
 *
 * @param {{ tenantId: string, usuarioId: string, papel: string, origem: 'usuario' }} ator
 * @param {string} pipelineId
 * @param {{ gatilhos: unknown[], mensagensPorPessoaPorDia?: unknown, versaoAtual?: number }} corpo
 */
export async function salvarGatilhosDoFunil(ator, pipelineId, corpo) {
  const { tenantId } = ator;
  const lidos = listaDeGatilhosSchema.safeParse(
    (corpo.gatilhos ?? []).map((gatilho) =>
      gatilho && typeof gatilho === 'object' ? { pipelineId, ...gatilho } : gatilho,
    ),
  );

  if (!lidos.success) {
    throw erroDosCampos(camposDoZod(lidos.error, 'gatilhos'));
  }

  const [funis, templates, equipe, configuracao, camposDeData] = await Promise.all([
    funisDoTenant(tenantId),
    templatesDoTenant(tenantId),
    listarIdsDaEquipe(tenantId),
    obterConfiguracao(tenantId, CHAVE_DOS_GATILHOS),
    camposDeDataDoTenant(tenantId),
  ]);
  const funil = funis.find((item) => item.id === pipelineId);
  const erros = errosDosGatilhos(/** @type {Gatilho[]} */ (lidos.data), {
    pipelineId,
    etapas: funil ? funil.etapas.map((etapa) => etapa.chave) : null,
    etapasDeGanho: funil
      ? funil.etapas.filter((etapa) => etapa.categoria === 'ganho').map((etapa) => etapa.chave)
      : [],
    templates: new Set(templates.map((template) => template.id)),
    responsaveis: new Set(equipe),
    camposDeData: new Set(camposDeData.map((campo) => campo.chave)),
  });

  if (Object.keys(erros).length > 0) {
    throw erroDosCampos(erros);
  }

  const atual = configuracaoDoValor(configuracao.valor);
  const novo = configuracaoSchema.safeParse({
    gatilhos: trocarGatilhosDoFunil(atual.gatilhos, pipelineId, lidos.data),
    mensagensPorPessoaPorDia: corpo.mensagensPorPessoaPorDia ?? atual.mensagensPorPessoaPorDia,
  });

  if (!novo.success) {
    throw erroDosCampos(camposDoZod(novo.error, 'configuracao'));
  }

  await salvarConfiguracao(
    tenantId,
    CHAVE_DOS_GATILHOS,
    novo.data,
    ator,
    corpo.versaoAtual === undefined ? {} : { versaoAtual: corpo.versaoAtual },
  );

  return obterGatilhos(tenantId, { pipelineId });
}
