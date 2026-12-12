/**
 * @file Etiquetas de conversa (S2-A07, INB-20): o catálogo do tenant (só o DONO gerencia) e o
 * vínculo com a conversa (DONO e OPERADOR etiquetam e tiram, desde que vejam a conversa, EQP-06).
 * O bot só aplica etiqueta que já existe e está ativa: nunca cria. Não é a tag da pessoa do CRM.
 * @layer service
 */
import { erroDeConflito, erroDeValidacao, erroNaoEncontrado } from '#core/errors/app-error.js';
import { buscarResponsavelDaConversa } from '#modules/nucleo/atendimento/inbox/adapters/tempo-real.repository.js';
import { ESCOPOS_DA_LISTA, TIPOS_DE_AVISO } from '#modules/nucleo/atendimento/inbox/constants.js';
import { recorteDoLeitor } from '#modules/nucleo/atendimento/inbox/services/inbox.service.js';
import { avisarConversa } from '#modules/nucleo/atendimento/inbox/tempo-real.publico.js';
import { podeVerConversa } from '#modules/nucleo/atendimento/inbox/visibilidade.js';

import {
  aplicarEtiqueta,
  atualizarEtiqueta,
  buscarEtiquetaPeloNome,
  contarConversasPorEtiqueta,
  criarEtiqueta,
  listarEtiquetas,
  removerEtiqueta,
} from '../adapters/etiquetas.repository.js';
import {
  LIMITES_DAS_ETIQUETAS,
  MENSAGENS_DAS_ETIQUETAS,
  ORIGENS_DA_ETIQUETA,
  RESULTADOS_DA_ETIQUETA,
} from '../constants.js';

/**
 * Quem age: o usuário logado.
 *
 * @typedef {{ tenantId: string, userId: string, role: string }} Leitor
 * @typedef {import('../adapters/etiquetas.repository.js').EtiquetaDoCatalogo} EtiquetaDoCatalogo
 */

const R = RESULTADOS_DA_ETIQUETA;

/**
 * GET /atendimento/etiquetas: o catálogo por nome, com quantas conversas abertas cada etiqueta tem
 * entre as que o leitor vê. O combobox pede só as ativas; a gestão pede também as desativadas.
 *
 * @param {Leitor} leitor
 * @param {{ incluirDesativadas: boolean }} filtro
 */
export async function listarCatalogoDeEtiquetas(leitor, { incluirDesativadas }) {
  const [etiquetas, totais] = await Promise.all([
    listarEtiquetas(leitor.tenantId, { incluirDesativadas }),
    contarConversasPorEtiqueta(leitor.tenantId, recorteDoLeitor(leitor, ESCOPOS_DA_LISTA.TODAS)),
  ]);

  return {
    itens: etiquetas.map((etiqueta) => ({ ...etiqueta, conversas: totais.get(etiqueta.id) ?? 0 })),
    limite: LIMITES_DAS_ETIQUETAS.POR_TENANT,
  };
}

/**
 * POST /atendimento/etiquetas (só o DONO, pela rota). Nome repetido (sem diferenciar maiúscula)
 * e catálogo cheio são recusados com mensagem para a tela.
 *
 * @param {Leitor} leitor
 * @param {{ nome: string, cor: string }} dados
 * @returns {Promise<EtiquetaDoCatalogo>}
 */
export async function criarEtiquetaDoCatalogo(leitor, { nome, cor }) {
  const resultado = await criarEtiqueta(leitor.tenantId, {
    nome,
    cor,
    limite: LIMITES_DAS_ETIQUETAS.POR_TENANT,
  });

  if ('recusa' in resultado) {
    throw resultado.recusa === 'repetida'
      ? erroDeConflito('nome', MENSAGENS_DAS_ETIQUETAS.NOME_REPETIDO)
      : erroDeValidacao('nome', MENSAGENS_DAS_ETIQUETAS.LIMITE_DO_CATALOGO);
  }

  return resultado.etiqueta;
}

/**
 * PATCH /atendimento/etiquetas/:etiquetaId (só o DONO, pela rota): renomear, trocar a cor ou
 * desativar e reativar. Desativar não tira a etiqueta das conversas que já a têm.
 *
 * @param {Leitor} leitor
 * @param {string} etiquetaId
 * @param {{ nome?: string, cor?: string, ativa?: boolean }} mudanca
 * @returns {Promise<EtiquetaDoCatalogo>}
 */
export async function editarEtiquetaDoCatalogo(leitor, etiquetaId, mudanca) {
  const resultado = await atualizarEtiqueta(leitor.tenantId, etiquetaId, mudanca);

  if ('recusa' in resultado) {
    throw resultado.recusa === 'repetida'
      ? erroDeConflito('nome', MENSAGENS_DAS_ETIQUETAS.NOME_REPETIDO)
      : erroNaoEncontrado(MENSAGENS_DAS_ETIQUETAS.ETIQUETA_NAO_ENCONTRADA);
  }

  return resultado.etiqueta;
}

/**
 * A conversa existe no tenant e o leitor pode vê-la; fora disso 404 (não se revela a conversa de
 * outro).
 *
 * @param {Leitor} leitor
 * @param {string} conversaId
 */
async function conferirConversaVisivel(leitor, conversaId) {
  const conversa = await buscarResponsavelDaConversa(leitor.tenantId, conversaId);

  if (!conversa || !podeVerConversa({ usuarioId: leitor.userId, papel: leitor.role }, conversa)) {
    throw erroNaoEncontrado(MENSAGENS_DAS_ETIQUETAS.CONVERSA_NAO_ENCONTRADA);
  }
}

/**
 * Traduz o resultado do repository em erro da API (ou segue, quando deu certo).
 *
 * @param {string} resultado
 */
function exigirSucesso(resultado) {
  if (resultado === R.SEM_CONVERSA) {
    throw erroNaoEncontrado(MENSAGENS_DAS_ETIQUETAS.CONVERSA_NAO_ENCONTRADA);
  }

  if (resultado === R.SEM_ETIQUETA) {
    throw erroNaoEncontrado(MENSAGENS_DAS_ETIQUETAS.ETIQUETA_NAO_ENCONTRADA);
  }

  if (resultado === R.DESATIVADA) {
    throw erroDeConflito('etiquetaId', MENSAGENS_DAS_ETIQUETAS.ETIQUETA_DESATIVADA);
  }

  if (resultado === R.LIMITE_DA_CONVERSA) {
    throw erroDeConflito('etiquetaId', MENSAGENS_DAS_ETIQUETAS.LIMITE_DA_CONVERSA);
  }
}

/**
 * PUT /atendimento/conversas/:conversaId/etiquetas/:etiquetaId: põe a etiqueta (idempotente).
 * Ao mudar, avisa as telas abertas da conversa (C12).
 *
 * @param {Leitor} leitor
 * @param {string} conversaId
 * @param {string} etiquetaId
 * @returns {Promise<{ conversaId: string, etiquetaId: string, alterou: boolean }>}
 */
export async function etiquetarConversa(leitor, conversaId, etiquetaId) {
  await conferirConversaVisivel(leitor, conversaId);

  const resultado = await aplicarEtiqueta(leitor.tenantId, {
    conversaId,
    etiquetaId,
    origem: ORIGENS_DA_ETIQUETA.PESSOA,
    usuarioId: leitor.userId,
    limite: LIMITES_DAS_ETIQUETAS.POR_CONVERSA,
  });

  exigirSucesso(resultado);

  if (resultado === R.APLICADA) {
    await avisarConversa(leitor.tenantId, conversaId, TIPOS_DE_AVISO.CONVERSA);
  }

  return { conversaId, etiquetaId, alterou: resultado === R.APLICADA };
}

/**
 * DELETE /atendimento/conversas/:conversaId/etiquetas/:etiquetaId: tira a etiqueta (idempotente;
 * a desativada também sai).
 *
 * @param {Leitor} leitor
 * @param {string} conversaId
 * @param {string} etiquetaId
 * @returns {Promise<{ conversaId: string, etiquetaId: string, alterou: boolean }>}
 */
export async function tirarEtiquetaDaConversa(leitor, conversaId, etiquetaId) {
  await conferirConversaVisivel(leitor, conversaId);

  const resultado = await removerEtiqueta(leitor.tenantId, {
    conversaId,
    etiquetaId,
    origem: ORIGENS_DA_ETIQUETA.PESSOA,
    usuarioId: leitor.userId,
  });

  exigirSucesso(resultado);

  if (resultado === R.REMOVIDA) {
    await avisarConversa(leitor.tenantId, conversaId, TIPOS_DE_AVISO.CONVERSA);
  }

  return { conversaId, etiquetaId, alterou: resultado === R.REMOVIDA };
}

/**
 * A ferramenta `etiquetar` do bot: põe na conversa a etiqueta do CATÁLOGO pelo nome. O bot nunca
 * cria etiqueta. Devolve o resultado em vez de lançar, para a ferramenta traduzir em código do C13.
 *
 * @param {{ tenantId: string, conversaId: string, nome: string }} pedido
 * @returns {Promise<{ resultado: string, etiqueta?: EtiquetaDoCatalogo }>}
 */
export async function etiquetarPeloBot({ tenantId, conversaId, nome }) {
  const etiqueta = await buscarEtiquetaPeloNome(tenantId, nome);

  if (!etiqueta) {
    return { resultado: R.SEM_ETIQUETA };
  }

  if (!etiqueta.ativa) {
    return { resultado: R.DESATIVADA, etiqueta };
  }

  const resultado = await aplicarEtiqueta(tenantId, {
    conversaId,
    etiquetaId: etiqueta.id,
    origem: ORIGENS_DA_ETIQUETA.BOT,
    limite: LIMITES_DAS_ETIQUETAS.POR_CONVERSA,
  });

  if (resultado === R.APLICADA) {
    await avisarConversa(tenantId, conversaId, TIPOS_DE_AVISO.CONVERSA);
  }

  return { resultado, etiqueta };
}
