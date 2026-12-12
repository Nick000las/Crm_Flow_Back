/**
 * @file SERVICE: o download do PDF do orçamento (S2-D03). Lê o orçamento salvo (o mesmo
 * `obterOrcamento` da tela, com a visibilidade do negócio já conferida pela rota), a marca do
 * tenant e a pessoa; gera sob o limite de concorrência; audita quem baixou (sem o conteúdo). O PDF
 * fica só em memória.
 * @layer service
 */
import { AppError } from '#core/errors/app-error.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  buscarMarcaDoTenant,
  buscarPessoaDoNegocio,
  registrarDownloadDoPdf,
} from '../adapters/crm-orcamento-pdf.repository.js';
import { MENSAGENS_PDF_ORCAMENTO, PDF_ORCAMENTO } from '../constants.js';
import { fusoDoTenant } from './forecast.service.js';
import { gerarPdfComLimite, gerarPdfDoOrcamento } from './orcamento-pdf.service.js';
import { marcaDoTenant, nomeDoArquivoDoOrcamento } from './orcamento-pdf-dados.service.js';
import { obterOrcamento } from './orcamentos.service.js';

/**
 * @param {unknown} erro
 * @returns {AppError | unknown}
 */
function erroPublico(erro) {
  const { codigo, divergencias } = /** @type {any} */ (erro) ?? {};

  if (codigo === 'OCUPADO') {
    return new AppError({
      statusCode: HTTP_STATUS.SERVICE_UNAVAILABLE,
      code: ERROR_CODES.RATE_LIMITED,
      message: MENSAGENS_PDF_ORCAMENTO.OCUPADO,
      headers: { 'Retry-After': String(PDF_ORCAMENTO.RETRY_AFTER_SEGUNDOS) },
    });
  }

  if (codigo === 'MUITO_GRANDE') {
    return new AppError({
      statusCode: HTTP_STATUS.CONFLICT,
      code: ERROR_CODES.RESOURCE_CONFLICT,
      message: MENSAGENS_PDF_ORCAMENTO.MUITO_GRANDE,
      details: { motivo: 'pdf_muito_grande' },
    });
  }

  if (Array.isArray(divergencias)) {
    return new AppError({
      statusCode: HTTP_STATUS.CONFLICT,
      code: ERROR_CODES.RESOURCE_CONFLICT,
      message: MENSAGENS_PDF_ORCAMENTO.DIVERGENCIA,
      details: { motivo: 'valores_divergentes' },
    });
  }

  return erro;
}

/**
 * @param {string} tenantId
 * @param {{ orcamentoId: string, dealId: string }} alvo
 * @param {{ usuarioId: string | null, papel?: string }} autor
 * @returns {Promise<{ buffer: Buffer, nomeDoArquivo: string }>}
 */
export async function baixarPdfDoOrcamento(tenantId, alvo, autor) {
  const inicio = Date.now();
  // 404 de orçamento que não é deste negócio/tenant sai daqui, antes de qualquer outra leitura.
  const orcamento = await obterOrcamento(tenantId, alvo);
  const [tenant, pessoa, fuso] = await Promise.all([
    buscarMarcaDoTenant(tenantId),
    buscarPessoaDoNegocio(tenantId, alvo.dealId),
    fusoDoTenant(tenantId),
  ]);
  const marca = marcaDoTenant({ nome: tenant?.nome, temaJson: tenant?.temaJson });
  let buffer;

  try {
    buffer = await gerarPdfComLimite(() => gerarPdfDoOrcamento(orcamento, marca, { pessoa, fuso }));
  } catch (erro) {
    throw erroPublico(erro);
  }

  await registrarDownloadDoPdf(tenantId, {
    usuarioId: autor.usuarioId,
    acao: PDF_ORCAMENTO.ACAO_AUDITORIA,
    entidade: PDF_ORCAMENTO.ENTIDADE_AUDITORIA,
    entidadeId: orcamento.id,
    detalhes: {
      numero: orcamento.numero,
      itens: orcamento.itens.length,
      bytes: buffer.length,
      duracaoMs: Date.now() - inicio,
    },
  });

  return { buffer, nomeDoArquivo: nomeDoArquivoDoOrcamento(orcamento.numero) };
}
