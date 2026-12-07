/**
 * @file Serviço do upload de mídia do atendente (INB-09): valida MIME e tamanho pelos `limites` do
 * adaptador do canal da conversa e grava pelo armazenamento do core (C5), devolvendo o `arquivoId`.
 */
import { guardarArquivo } from '#core/armazenamento/armazenamento.js';
import { normalizarMime } from '#core/armazenamento/tipos.js';
import { AppError, erroDeValidacao, erroNaoEncontrado } from '#core/errors/app-error.js';
import { obterAdaptador } from '#modules/nucleo/atendimento/canais/adaptadores.js';
import { ErroDoCanal } from '#modules/nucleo/atendimento/canais/erro-do-canal.js';
import { MODULO_ATENDIMENTO } from '#modules/nucleo/atendimento/constants.js';
import { podeVerConversa } from '#modules/nucleo/atendimento/inbox/visibilidade.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';
import { uuidSchema } from '#shared/validators/index.js';

import { buscarConversaParaEnvio } from '../adapters/envio.repository.js';
import { MENSAGENS_DO_ENVIO, MENSAGENS_DO_UPLOAD, MIDIAS_DO_UPLOAD } from '../constants.js';

/**
 * Regras (INB-09, C5 + C9):
 *
 * - A conversa tem de existir no tenant e ser visível a quem sobe (404 se não).
 * - O MIME tem de estar em `limites.mimesSaida` de imagem, áudio ou documento do canal da
 *   conversa; o tamanho, de 1 byte até `limites.midiaMaxBytes[tipo]`. Falha = 400 com o campo
 *   (`mime` ou `tamanho`), antes de gravar. Assinatura e extensão são conferidas pelo C5.
 * - Grava no módulo `atendimento`. Arquivo que o C5 deixou `indisponivel` (cota, provedor) não é
 *   devolvido: 503.
 * - O C5 não guarda a conversa de origem. O envio (S1-E05) recusa o arquivo que já está em
 *   mensagem de conversa que a pessoa não vê (`podeUsarArquivoNoEnvio`).
 *
 * @param {{
 *   tenantId: string,
 *   conversaId: string,
 *   leitor: import('#modules/nucleo/atendimento/inbox/visibilidade.js').Leitor,
 *   arquivo: { buffer: Uint8Array, mime: string, nome?: string },
 * }} pedido
 * @returns {Promise<{ arquivoId: string, midia: string, mime: string, tamanho: number }>}
 */
export async function subirArquivoDoAtendente({ tenantId, conversaId, leitor, arquivo }) {
  if (!uuidSchema.safeParse(conversaId).success) {
    throw erroNaoEncontrado(MENSAGENS_DO_ENVIO.CONVERSA_NAO_ENCONTRADA);
  }

  const conversa = await buscarConversaParaEnvio(tenantId, conversaId);

  if (!conversa || !podeVerConversa(leitor, conversa)) {
    throw erroNaoEncontrado(MENSAGENS_DO_ENVIO.CONVERSA_NAO_ENCONTRADA);
  }

  const limites = limitesDoCanal(conversa.canalTipo);
  const mime = normalizarMime(arquivo.mime);
  const tamanho = arquivo.buffer.byteLength;
  const midia = MIDIAS_DO_UPLOAD.find((tipo) => limites.mimesSaida[tipo]?.includes(mime));

  if (!midia) {
    throw erroDeValidacao('mime', MENSAGENS_DO_UPLOAD.MIME_NAO_ACEITO);
  }

  if (tamanho <= 0) {
    throw erroDeValidacao('tamanho', MENSAGENS_DO_UPLOAD.ARQUIVO_VAZIO);
  }

  if (tamanho > limites.midiaMaxBytes[midia]) {
    throw erroDeValidacao('tamanho', MENSAGENS_DO_UPLOAD.TAMANHO_EXCEDIDO);
  }

  const { arquivoId, estado } = await guardarArquivo({
    tenantId,
    modulo: MODULO_ATENDIMENTO,
    mime,
    nome: arquivo.nome,
    buffer: arquivo.buffer,
  });

  if (estado !== 'disponivel') {
    throw new AppError({
      statusCode: HTTP_STATUS.SERVICE_UNAVAILABLE,
      code: ERROR_CODES.EXTERNAL_SERVICE_UNAVAILABLE,
      message: MENSAGENS_DO_UPLOAD.INDISPONIVEL,
    });
  }

  return { arquivoId, midia, mime, tamanho };
}

/**
 * Os `limites` do adaptador do canal; tipo sem adaptador é erro de configuração (503).
 *
 * @param {string} canalTipo
 */
function limitesDoCanal(canalTipo) {
  try {
    return obterAdaptador(canalTipo).limites;
  } catch (erro) {
    if (!(erro instanceof ErroDoCanal)) {
      throw erro;
    }

    throw new AppError({
      statusCode: HTTP_STATUS.SERVICE_UNAVAILABLE,
      code: ERROR_CODES.EXTERNAL_SERVICE_UNAVAILABLE,
      message: MENSAGENS_DO_ENVIO.CANAL_NAO_SUPORTADO,
    });
  }
}
