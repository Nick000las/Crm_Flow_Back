/**
 * @file Lê o único arquivo de um pedido multipart (campo `arquivo`), para quem sobe arquivo ao
 * armazenamento do core (C5): o upload de mídia do atendimento e o comprovante do financeiro.
 */
import { erroDeValidacao } from '#core/errors/app-error.js';

const CAMPO_DO_ARQUIVO = 'arquivo';
const CODIGO_ARQUIVO_GRANDE = 'FST_REQ_FILE_TOO_LARGE';

/**
 * @typedef {{ NAO_MULTIPART: string, SEM_ARQUIVO: string, TAMANHO_EXCEDIDO: string }} MensagensDoUpload
 */

/**
 * O primeiro arquivo do campo `arquivo`; os outros campos são descartados. Quem registra o
 * `@fastify/multipart` no escopo define o teto (`limits.fileSize`): passar dele vira 400 no campo
 * `tamanho`. Sem multipart ou sem o campo: 400 no campo `arquivo`.
 *
 * @param {import('fastify').FastifyRequest} req
 * @param {MensagensDoUpload} mensagens
 * @returns {Promise<{ buffer: Buffer, mime: string, nome: string }>}
 */
export async function lerArquivoDoMultipart(req, mensagens) {
  if (!req.isMultipart()) {
    throw erroDeValidacao(CAMPO_DO_ARQUIVO, mensagens.NAO_MULTIPART);
  }

  for await (const parte of req.parts()) {
    if (parte.type !== 'file') {
      continue;
    }

    if (parte.fieldname !== CAMPO_DO_ARQUIVO) {
      await parte.toBuffer();
      continue;
    }

    try {
      return { buffer: await parte.toBuffer(), mime: parte.mimetype, nome: parte.filename };
    } catch (erro) {
      if (/** @type {{ code?: string }} */ (erro)?.code === CODIGO_ARQUIVO_GRANDE) {
        throw erroDeValidacao('tamanho', mensagens.TAMANHO_EXCEDIDO);
      }

      throw erro;
    }
  }

  throw erroDeValidacao(CAMPO_DO_ARQUIVO, mensagens.SEM_ARQUIVO);
}
