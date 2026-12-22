/**
 * @file SERVICE: validade por trecho e trilha de auditoria dos documentos da base (S3-F07, só
 * DONO). Trecho vencido sai da busca do bot. Reprocessar o documento recria os trechos e apaga a
 * validade de cada um (a tela avisa); a trilha permanece.
 * @layer service
 */
import { Buffer } from 'node:buffer';

import { erroDeValidacao, erroNaoEncontrado } from '#core/errors/app-error.js';
import { invalidarConhecimentoDoTenant } from '#modules/nucleo/atendimento/conhecimento/busca-hibrida/busca-hibrida.publico.js';
import { uuidSchema } from '#shared/validators/index.js';

import { buscarDocumento } from '../adapters/documentos.repository.js';
import {
  buscarTrecho,
  gravarValidadeDoTrecho,
  listarTrechos,
  listarTrilha,
} from '../adapters/trechos.repository.js';
import { dataDeCalendario, situacaoDeUso, validoAteDaData } from '../configuracao.js';
import { MENSAGENS_DOS_DOCUMENTOS, PAGINA_DA_TRILHA } from '../constants.js';

const SEPARADOR_DO_CURSOR = '|';
const MARCA_DO_BANCO = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,6})?\+00(:00)?$/u;

/** @param {import('../adapters/trechos.repository.js').TrechoSalvo} trecho */
function trechoParaApi(trecho) {
  return {
    id: trecho.id,
    posicao: trecho.posicao,
    pagina: trecho.pagina,
    texto: trecho.texto,
    tokens: trecho.tokens,
    validoAte: dataDeCalendario(trecho.validoAte),
    situacao: situacaoDeUso({ arquivadoEm: null, validoAte: trecho.validoAte }, new Date()),
  };
}

/** @param {string} tenantId @param {string} documentoId */
async function exigirDocumento(tenantId, documentoId) {
  const documento = await buscarDocumento(tenantId, documentoId);

  if (!documento) {
    throw erroNaoEncontrado(MENSAGENS_DOS_DOCUMENTOS.NAO_ENCONTRADO);
  }

  return documento;
}

/**
 * GET /atendimento/conhecimento/documentos/:id/trechos.
 *
 * @param {string} tenantId
 * @param {string} documentoId
 */
export async function listarTrechosDoDocumento(tenantId, documentoId) {
  await exigirDocumento(tenantId, documentoId);

  return { itens: (await listarTrechos(tenantId, documentoId)).map(trechoParaApi) };
}

/**
 * PUT /atendimento/conhecimento/documentos/:id/trechos/:trechoId. Sem mudança, não grava.
 *
 * @param {string} tenantId
 * @param {string | null} usuarioId
 * @param {{ documentoId: string, trechoId: string, validoAte: string | null }} pedido
 */
export async function editarValidadeDoTrecho(
  tenantId,
  usuarioId,
  { documentoId, trechoId, validoAte },
) {
  const documento = await exigirDocumento(tenantId, documentoId);
  const atual = await buscarTrecho(tenantId, documentoId, trechoId);

  if (!atual) {
    throw erroNaoEncontrado(MENSAGENS_DOS_DOCUMENTOS.TRECHO_NAO_ENCONTRADO);
  }

  const antes = dataDeCalendario(atual.validoAte);

  if (antes === validoAte) {
    return trechoParaApi(atual);
  }

  const gravado = await gravarValidadeDoTrecho(
    tenantId,
    { documentoId, trechoId, validoAte: validoAteDaData(validoAte) },
    { usuarioId, nome: documento.nome, antes, depois: validoAte },
  );

  if (!gravado) {
    throw erroNaoEncontrado(MENSAGENS_DOS_DOCUMENTOS.TRECHO_NAO_ENCONTRADO);
  }

  await invalidarConhecimentoDoTenant(tenantId);

  return trechoParaApi(gravado);
}

/** @param {string | undefined} cursor */
function lerCursor(cursor) {
  if (!cursor) {
    return null;
  }

  const [marca, id] = Buffer.from(cursor, 'base64url').toString('utf8').split(SEPARADOR_DO_CURSOR);

  if (!MARCA_DO_BANCO.test(marca ?? '') || !uuidSchema.safeParse(id).success) {
    throw erroDeValidacao('cursor', MENSAGENS_DOS_DOCUMENTOS.CURSOR_INVALIDO);
  }

  return { marca, id };
}

/**
 * GET /atendimento/conhecimento/documentos/auditoria?cursor=.
 *
 * @param {string} tenantId
 * @param {{ cursor?: string }} [filtro]
 */
export async function listarAuditoriaDosDocumentos(tenantId, { cursor } = {}) {
  const linhas = await listarTrilha(tenantId, {
    cursor: lerCursor(cursor),
    limite: PAGINA_DA_TRILHA + 1,
  });
  const pagina = linhas.slice(0, PAGINA_DA_TRILHA);
  const ultima = pagina.at(-1);

  return {
    itens: pagina.map((linha) => ({
      id: linha.id,
      documentoId: linha.documentoId,
      trechoId: linha.trechoId,
      posicaoDoTrecho: linha.posicaoDoTrecho,
      nome: linha.nome,
      campo: linha.campo,
      antes: linha.antes,
      depois: linha.depois,
      usuario: linha.usuarioId ? { id: linha.usuarioId, nome: linha.usuarioNome } : null,
      criadaEm: linha.criadaEm,
    })),
    proximoCursor:
      linhas.length > PAGINA_DA_TRILHA
        ? Buffer.from(`${ultima.marca}${SEPARADOR_DO_CURSOR}${ultima.id}`).toString('base64url')
        : null,
  };
}
