/**
 * @file Efeitos da parte de vendas da rodada do bot: lê os campos que o BOT pode propor
 * (S1-C04; as tags, S1-B09, em `tags.service.js`), grava os dados extraídos pelo `gravarCamposPeloBot` e as tags pelo
 * `aplicarTagsPeloBot`, e manda pendências e recusas ao atendente; no lead quente (S1-C10),
 * registra a oportunidade da ação `lead_qualificado` e notifica o responsável com o resumo. No
 * modo teste nada grava nem notifica: devolve o que faria.
 * @layer service
 */
import { criarNotificacoes, donosAtivosDoTenant } from '#core/notificacoes/notificacoes.js';
import { obterApiPublica } from '#core/registry/modules.js';
import { buscarUsuarioBot } from '#core/tenant/usuario-bot.js';
import { DEPENDENCIAS_DO_CRM, MODULO_ATENDIMENTO } from '#modules/nucleo/atendimento/constants.js';
import {
  CODIGOS_DE_AVISO,
  TIPOS_DE_AVISO,
} from '#modules/nucleo/atendimento/inbox/tempo-real.publico.js';
import { avisarSemFalhar } from '#modules/nucleo/atendimento/services/avisar-conversa.service.js';
import {
  avisarPessoaArquivada,
  avisarSeRecusadaPorPessoaArquivada,
} from '#modules/nucleo/atendimento/services/avisar-pessoa-arquivada.service.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';

import { lerResponsavelDaConversa } from '../adapters/vendas.repository.js';
import {
  ACAO_DO_LEAD_QUENTE,
  DESTINATARIOS,
  LIMITES_DE_VENDAS,
  MOTIVO_DESTINO_NAO_CONFIGURADO,
  MOTIVOS_DA_PROPOSTA,
  MOTIVOS_DO_DESCARTE,
  NOTIFICACOES_DE_VENDAS,
  RESULTADOS_DA_OPORTUNIDADE,
  RESULTADOS_DAS_TAGS,
  ROTULOS_DOS_MOTIVOS,
} from '../constants.js';
import { separarProposta } from '../extracao.js';

/**
 * Regras:
 * - Só o que o CRM liberou ao BOT para editar é pedido ao modelo e proposto; a gravação passa
 *   por `gravarCamposPeloBot`, que confere a permissão de novo. O bot nunca troca o que uma pessoa
 *   preencheu.
 * - Pendência (campo não liberado, duplicidade, valor diferente do cadastro, conversa sem
 *   pessoa, escrita recusada) e recusa (valor inválido...) vão ao atendente: aviso C12 `aviso`
 *   com `escrita_negada` na conversa e notificação no sino com os valores.
 * - Tags (S1-B09): só as que o CRM listou ao BOT (`listarTagsDoBot`: ativas, com `tag.alterar` e
 *   o campo Tags liberado) vão ao modelo, só para pessoa ligada que aceita escrita; a gravação
 *   passa por `aplicarTagsPeloBot`, que confere tudo de novo e não duplica.
 * - Pessoa arquivada: a API recusa (409, ou `motivo` nas tags) e o inbox é avisado.
 * - Nunca lança: falha vira log só com ids e códigos; a resposta ao cliente não depende disto.
 * - Vale também no modo `shadow`: o que se grava é o que o cliente disse (não o rascunho do bot),
 *   dentro do que o contrato C2/C3 v2 libera ao BOT.
 * - Extração a cada turno (S2-AJ03 a): roda em toda rodada que consulta a IA, no mesmo JSON da
 *   decisão. A gravação pede `protegerPreenchidos` (o CRM só troca campo que o próprio BOT
 *   escreveu; o que uma pessoa preencheu vira pendência, conferido com a pessoa travada) e leva a
 *   `rodadaId` ao histórico do CRM. Pessoa anonimizada ou não lida: os dados são descartados,
 *   sem gravar nem avisar.
 *
 * @typedef {import('../extracao.js').CampoDaExtracao} CampoDaExtracao
 * @typedef {import('../pedido.js').VendasDaRodada} VendasDaRodada
 * @typedef {{ chave: string, rotulo?: string, valor?: unknown, motivo: string, mensagem?: string }} ItemParaRevisar
 */

const PREFIXO_DO_LOG = '[atendimento]';
const TAMANHO_DA_DATA = 10;

/** `motivo` de `aplicarTagsPeloBot` para a pessoa arquivada (C3 v2). */
const MOTIVO_PESSOA_ARQUIVADA = 'pessoa_arquivada';

/** `situacao` de `lerContextoPessoa` para o titular anonimizado (C3 v2, C4). */
const SITUACAO_ANONIMIZADA = 'anonimizada';

/** @param {VendasDaRodada} vendas */
const tagsDaRodada = (vendas) => (Array.isArray(vendas.tags) ? vendas.tags : []);

/** @param {unknown} erro */
function codigoDoErro(erro) {
  const { code, name } = /** @type {{ code?: unknown, name?: unknown }} */ (erro ?? {});

  if (typeof code === 'string' && code) {
    return code;
  }

  return typeof name === 'string' && name ? name : 'erro';
}

/** @param {unknown} erro */
const ehProibido = (erro) =>
  /** @type {{ statusCode?: number }} */ (erro ?? {}).statusCode === HTTP_STATUS.FORBIDDEN;

/** @param {unknown} erro */
const semDestino = (erro) =>
  /** @type {{ statusCode?: number, details?: { motivo?: string } }} */ (erro ?? {}).statusCode ===
    HTTP_STATUS.CONFLICT &&
  /** @type {any} */ (erro).details?.motivo === MOTIVO_DESTINO_NAO_CONFIGURADO;

function apiDoCrm() {
  try {
    return obterApiPublica(DEPENDENCIAS_DO_CRM.MODULO);
  } catch {
    return null;
  }
}

/** @param {string} tenantId */
async function atorDoBot(tenantId) {
  const usuarioId = await buscarUsuarioBot(tenantId);

  return usuarioId
    ? { tenantId, usuarioId, papel: /** @type {'BOT'} */ (ROLES.BOT), origem: 'bot' }
    : null;
}

/**
 * Os campos que o BOT pode propor (C3 v2 `listarCamposDaExtracao`). Sem CRM, sem bot, sem
 * `pessoa.editar` ou com erro: nenhum (nada é proposto). O modo teste usa o dublê.
 *
 * @param {string} tenantId
 * @returns {Promise<CampoDaExtracao[]>}
 */
export async function lerCamposDaExtracao(tenantId) {
  const api = apiDoCrm();

  if (typeof api?.listarCamposDaExtracao !== 'function') {
    return [];
  }

  try {
    const ator = await atorDoBot(tenantId);

    if (!ator) {
      return [];
    }

    const { campos } = /** @type {{ campos: CampoDaExtracao[] }} */ (
      await api.listarCamposDaExtracao(ator)
    );

    return Array.isArray(campos) ? campos : [];
  } catch (erro) {
    console.warn(
      `${PREFIXO_DO_LOG} bot sem os campos da extração (tenant ${tenantId}): ${codigoDoErro(erro)}`,
    );

    return [];
  }
}

/**
 * Quem recebe a notificação: o responsável da conversa; sem ele, os DONOs ativos.
 *
 * @param {string} tenantId
 * @param {string} conversaId
 */
async function destinatariosDaConversa(tenantId, conversaId) {
  const responsavel = await lerResponsavelDaConversa(tenantId, conversaId);

  return responsavel
    ? { tipo: DESTINATARIOS.RESPONSAVEL_DA_CONVERSA, usuarios: [responsavel] }
    : { tipo: DESTINATARIOS.GESTAO, usuarios: await donosAtivosDoTenant(tenantId) };
}

/**
 * @param {{ tenantId: string, conversaId: string, tipo: string, titulo: string, corpo: string,
 *   dados: Record<string, unknown>, chaveDedup: string }} pedido
 */
async function notificar({ tenantId, conversaId, tipo, titulo, corpo, dados, chaveDedup }) {
  const destino = await destinatariosDaConversa(tenantId, conversaId);

  await criarNotificacoes(
    tenantId,
    destino.usuarios.map((usuarioId) => ({
      usuarioId,
      modulo: MODULO_ATENDIMENTO,
      tipo,
      titulo,
      corpo,
      dados,
      chaveDedup,
    })),
  );

  return { destinatarios: destino.tipo, notificados: destino.usuarios.length };
}

/** @param {unknown} valor */
const valorLegivel = (valor) => (Array.isArray(valor) ? valor.join(', ') : String(valor));

/**
 * @param {ItemParaRevisar[]} itens
 * @returns {string}
 */
function corpoDaRevisao(itens) {
  const linhas = itens.slice(0, LIMITES_DE_VENDAS.ITENS_NO_CORPO).map((item) => {
    const motivo = item.mensagem ?? ROTULOS_DOS_MOTIVOS[item.motivo] ?? item.motivo;
    const valor = item.valor === undefined ? '' : `: ${valorLegivel(item.valor)}`;

    return `- ${item.rotulo ?? item.chave}${valor} (${motivo})`;
  });
  const resto = itens.length - linhas.length;

  return [
    'O Assistente não gravou estes dados que o cliente informou na conversa:',
    ...linhas,
    ...(resto > 0 ? [`e mais ${resto}.`] : []),
  ].join('\n');
}

/**
 * Por que os dados extraídos desta rodada não vão nem ao CRM nem ao atendente (S2-AJ03); `null`
 * se vão. Pessoa anonimizada (LGPD, C4): o titular pediu o apagamento, então nada do que ele
 * disser é guardado nem mostrado. Pessoa ligada mas não lida (CRM fora, erro): sem saber o que
 * já está preenchido, o bot não grava; a extração tenta de novo no turno seguinte.
 *
 * @param {string | null} leadId
 * @param {{ situacao?: string | null } | null | undefined} pessoa
 * @returns {string | null}
 */
export function motivoParaDescartarDados(leadId, pessoa) {
  if (!leadId) {
    return null;
  }

  if (!pessoa) {
    return MOTIVOS_DO_DESCARTE.PESSOA_NAO_LIDA;
  }

  return pessoa.situacao === SITUACAO_ANONIMIZADA ? MOTIVOS_DO_DESCARTE.PESSOA_ANONIMIZADA : null;
}

/**
 * Grava os dados propostos. Devolve o que gravou e o que fica para o atendente.
 *
 * @param {{ api: any, ator: any, tenantId: string, conversaId: string, leadId: string | null,
 *   rodadaId: string | null, aGravar: Record<string, unknown>, campos: CampoDaExtracao[],
 *   estado: { arquivada: boolean, negada: boolean } }} pedido
 * @returns {Promise<{ gravados: string[], paraRevisar: ItemParaRevisar[] }>}
 */
async function gravarDados({
  api,
  ator,
  tenantId,
  conversaId,
  leadId,
  rodadaId,
  aGravar,
  campos,
  estado,
}) {
  const rotulo = (chave) => campos.find((campo) => campo.chave === chave)?.rotulo ?? chave;
  /** @param {string} motivo */
  const todosComo = (motivo) =>
    Object.entries(aGravar).map(([chave, valor]) => ({
      chave,
      rotulo: rotulo(chave),
      valor,
      motivo,
    }));

  if (Object.keys(aGravar).length === 0) {
    return { gravados: [], paraRevisar: [] };
  }

  if (!leadId) {
    return { gravados: [], paraRevisar: todosComo(MOTIVOS_DA_PROPOSTA.CONVERSA_SEM_PESSOA) };
  }

  if (!ator || typeof api?.gravarCamposPeloBot !== 'function') {
    return { gravados: [], paraRevisar: todosComo(MOTIVOS_DA_PROPOSTA.ESCRITA_RECUSADA) };
  }

  try {
    // `protegerPreenchidos` (S2-AJ03): o CRM só troca campo preenchido que o próprio BOT escreveu,
    // conferido com a pessoa travada; o que uma pessoa preencheu vira pendência, nunca é trocado.
    const resultado = await api.gravarCamposPeloBot(ator, leadId, aGravar, {
      conversaId,
      ...(rodadaId ? { rodadaId } : {}),
      protegerPreenchidos: true,
    });

    if (resultado.negacao) {
      estado.negada = true;
    }

    return {
      gravados: resultado.gravados ?? [],
      paraRevisar: [
        ...(resultado.pendencias ?? []),
        ...(resultado.recusados ?? []).map((recusa) => ({
          ...recusa,
          rotulo: rotulo(recusa.chave),
          valor: aGravar[recusa.chave],
        })),
      ],
    };
  } catch (erro) {
    if (await avisarSeRecusadaPorPessoaArquivada(erro, tenantId, leadId)) {
      estado.arquivada = true;
    } else {
      estado.negada ||= ehProibido(erro);

      console.warn(
        `${PREFIXO_DO_LOG} dados do bot não gravados: conversa ${conversaId} (tenant ${tenantId}): ${codigoDoErro(erro)}`,
      );
    }

    return { gravados: [], paraRevisar: todosComo(MOTIVOS_DA_PROPOSTA.ESCRITA_RECUSADA) };
  }
}

/**
 * Aplica as tags propostas (C3 v2 `aplicarTagsPeloBot`, S1-B09). Pessoa arquivada: o CRM devolve
 * `motivo` sem gravar (ou 409) e o inbox é avisado. Nunca lança.
 *
 * @param {{ api: any, ator: any, tenantId: string, conversaId: string, leadId: string | null,
 *   tags: string[], estado: { arquivada: boolean, negada: boolean } }} pedido
 * @returns {Promise<{ resultado: string, aplicadas?: number, ignoradas?: number }>}
 */
async function aplicarTags({ api, ator, tenantId, conversaId, leadId, tags, estado }) {
  if (!leadId) {
    return { resultado: RESULTADOS_DAS_TAGS.SEM_PESSOA };
  }

  if (estado.arquivada || !ator || typeof api?.aplicarTagsPeloBot !== 'function') {
    return { resultado: RESULTADOS_DAS_TAGS.RECUSADAS };
  }

  try {
    const resultado = await api.aplicarTagsPeloBot(ator, leadId, { tags });

    if (resultado.motivo) {
      if (resultado.motivo === MOTIVO_PESSOA_ARQUIVADA) {
        estado.arquivada = true;
        await avisarPessoaArquivada(tenantId, leadId);
      }

      return { resultado: RESULTADOS_DAS_TAGS.RECUSADAS };
    }

    return {
      resultado: RESULTADOS_DAS_TAGS.APLICADAS,
      aplicadas: (resultado.aplicadas ?? []).length,
      ignoradas: (resultado.ignoradas ?? []).length,
    };
  } catch (erro) {
    if (await avisarSeRecusadaPorPessoaArquivada(erro, tenantId, leadId)) {
      estado.arquivada = true;
    } else {
      estado.negada ||= ehProibido(erro);

      console.warn(
        `${PREFIXO_DO_LOG} tags do bot não aplicadas: conversa ${conversaId} (tenant ${tenantId}): ${codigoDoErro(erro)}`,
      );
    }

    return { resultado: RESULTADOS_DAS_TAGS.RECUSADAS };
  }
}

/**
 * A oportunidade do lead quente (C3 v2 `registrarOportunidadeDaAcao`, ação
 * `lead_qualificado`). Sem destino configurado (409 `destino_nao_configurado`): só não cria.
 *
 * @param {{ api: any, ator: any, tenantId: string, leadId: string | null,
 *   estado: { arquivada: boolean, negada: boolean } }} pedido
 * @returns {Promise<{ resultado: string, oportunidadeId?: string }>}
 */
async function registrarOportunidade({ api, ator, tenantId, leadId, estado }) {
  if (!leadId) {
    return { resultado: RESULTADOS_DA_OPORTUNIDADE.SEM_PESSOA };
  }

  if (estado.arquivada || !ator || typeof api?.registrarOportunidadeDaAcao !== 'function') {
    return { resultado: RESULTADOS_DA_OPORTUNIDADE.RECUSADA };
  }

  try {
    const { oportunidade, criada } = await api.registrarOportunidadeDaAcao(ator, leadId, {
      acao: ACAO_DO_LEAD_QUENTE,
    });

    return {
      resultado: criada ? RESULTADOS_DA_OPORTUNIDADE.CRIADA : RESULTADOS_DA_OPORTUNIDADE.ATUALIZADA,
      oportunidadeId: oportunidade?.id,
    };
  } catch (erro) {
    if (semDestino(erro)) {
      return { resultado: RESULTADOS_DA_OPORTUNIDADE.DESTINO_NAO_CONFIGURADO };
    }

    if (await avisarSeRecusadaPorPessoaArquivada(erro, tenantId, leadId)) {
      estado.arquivada = true;
    } else {
      estado.negada ||= ehProibido(erro);

      console.warn(
        `${PREFIXO_DO_LOG} oportunidade do lead quente não registrada (tenant ${tenantId}): ${codigoDoErro(erro)}`,
      );
    }

    return { resultado: RESULTADOS_DA_OPORTUNIDADE.RECUSADA };
  }
}

/**
 * O texto da notificação do lead quente: quem (o nome, se o BOT lê) e o resumo do modelo.
 *
 * @param {VendasDaRodada} vendas
 */
function textoDoLeadQuente(vendas) {
  const nome = vendas.pessoa?.campos?.nome;
  const quem = typeof nome === 'string' && nome.trim() ? nome.trim() : 'Um cliente';

  return `${quem} mostrou intenção de compra na conversa.\nResumo: ${
    vendas.resumoDoLead ?? 'o Assistente não deixou resumo; veja a conversa.'
  }`;
}

/**
 * O que o modo teste devolve: nada grava, nada notifica e o CRM não é chamado (dublê, como a
 * pessoa e o catálogo do simulador). A oportunidade sai como "faria", com a ação.
 *
 * @param {VendasDaRodada} vendas
 */
function simular(vendas) {
  const { aGravar, pendencias } = separarProposta(vendas.dados, vendas.campos, vendas.pessoa);
  /** @type {Record<string, unknown>} */
  const simulado = {};

  if (Object.keys(vendas.dados).length > 0) {
    simulado.dados = { gravaria: aGravar, paraRevisar: pendencias };
  }

  if (tagsDaRodada(vendas).length > 0) {
    simulado.tags = { resultado: RESULTADOS_DAS_TAGS.SIMULADAS, aplicaria: tagsDaRodada(vendas) };
  }

  if (vendas.leadQuente) {
    simulado.leadQuente = {
      notificacao: {
        titulo: NOTIFICACOES_DE_VENDAS.LEAD_QUENTE.TITULO,
        corpo: textoDoLeadQuente(vendas),
      },
      oportunidade: { resultado: RESULTADOS_DA_OPORTUNIDADE.SIMULADA, acao: ACAO_DO_LEAD_QUENTE },
    };
  }

  return simulado;
}

/**
 * Aplica a parte de vendas de uma rodada já decidida e gravada.
 *
 * @param {{ teste: boolean, tenantId: string, conversaId: string, leadId: string | null,
 *   rodadaId: string, vendas?: VendasDaRodada | null, agora?: Date }} pedido
 * @returns {Promise<Record<string, unknown> | null>}  no real, só contagens e códigos
 */
export async function aplicarVendas({
  teste,
  tenantId,
  conversaId,
  leadId,
  rodadaId,
  vendas,
  agora = new Date(),
}) {
  if (
    !vendas ||
    (Object.keys(vendas.dados).length === 0 && !vendas.leadQuente && !tagsDaRodada(vendas).length)
  ) {
    return null;
  }

  try {
    if (teste) {
      return simular(vendas);
    }

    const api = apiDoCrm();
    const ator = await atorDoBot(tenantId);
    const estado = { arquivada: false, negada: false };
    // S2-AJ03: anonimizada ou pessoa não lida, nada da extração vai ao CRM nem ao atendente.
    const descarte = motivoParaDescartarDados(leadId, vendas.pessoa);
    const dados = descarte ? {} : vendas.dados;
    const { aGravar, pendencias } = separarProposta(dados, vendas.campos, vendas.pessoa, {
      autoriaNoCrm: true,
    });
    const gravacao = await gravarDados({
      api,
      ator,
      tenantId,
      conversaId,
      leadId,
      rodadaId,
      aGravar,
      campos: vendas.campos,
      estado,
    });
    const paraRevisar = [...pendencias, ...gravacao.paraRevisar];
    /** @type {Record<string, unknown>} */
    const resultado = {
      gravados: gravacao.gravados.length,
      paraRevisar: paraRevisar.length,
      ...(descarte ? { descartados: Object.keys(vendas.dados).length, motivo: descarte } : {}),
    };

    if (gravacao.gravados.length > 0) {
      // Auditoria da extração (S2-AJ03): só ids e chaves no log; valor e autor no histórico do CRM.
      console.info(
        `${PREFIXO_DO_LOG} extração gravada: rodada ${rodadaId}, conversa ${conversaId} (tenant ${tenantId}): ${gravacao.gravados.join(', ')}`,
      );
    }

    if (paraRevisar.length > 0) {
      estado.negada = true;

      await notificar({
        tenantId,
        conversaId,
        tipo: NOTIFICACOES_DE_VENDAS.DADOS_PARA_REVISAR.TIPO,
        titulo: NOTIFICACOES_DE_VENDAS.DADOS_PARA_REVISAR.TITULO,
        corpo: corpoDaRevisao(paraRevisar),
        dados: { conversaId, pessoaId: leadId, rodadaId, itens: paraRevisar },
        chaveDedup: `${NOTIFICACOES_DE_VENDAS.DADOS_PARA_REVISAR.TIPO}:${rodadaId}`,
      });
    }

    if (tagsDaRodada(vendas).length > 0) {
      resultado.tags = await aplicarTags({
        api,
        ator,
        tenantId,
        conversaId,
        leadId,
        tags: tagsDaRodada(vendas),
        estado,
      });
    }

    if (vendas.leadQuente) {
      const oportunidade = await registrarOportunidade({ api, ator, tenantId, leadId, estado });
      const dia = agora.toISOString().slice(0, TAMANHO_DA_DATA);

      resultado.oportunidade = oportunidade.resultado;

      resultado.leadQuente = await notificar({
        tenantId,
        conversaId,
        tipo: NOTIFICACOES_DE_VENDAS.LEAD_QUENTE.TIPO,
        titulo: NOTIFICACOES_DE_VENDAS.LEAD_QUENTE.TITULO,
        corpo: textoDoLeadQuente(vendas),
        dados: {
          conversaId,
          pessoaId: leadId,
          rodadaId,
          oportunidadeId: oportunidade.oportunidadeId ?? null,
        },
        // Um aviso por conversa e dia: o lead não vira "quente" de novo a cada mensagem.
        chaveDedup: `${NOTIFICACOES_DE_VENDAS.LEAD_QUENTE.TIPO}:${conversaId}:${dia}`,
      });
    }

    if (estado.negada && !estado.arquivada) {
      await avisarSemFalhar(tenantId, conversaId, TIPOS_DE_AVISO.AVISO, {
        codigo: CODIGOS_DE_AVISO.ESCRITA_NEGADA,
      });
    }

    return resultado;
  } catch (erro) {
    console.warn(
      `${PREFIXO_DO_LOG} vendas do bot não aplicadas: rodada ${rodadaId} (tenant ${tenantId}): ${codigoDoErro(erro)}`,
    );

    return null;
  }
}
