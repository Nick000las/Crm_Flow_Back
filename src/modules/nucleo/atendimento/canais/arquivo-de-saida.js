/**
 * @file Leitura do arquivo do C5 que o adaptador de canal envia como mídia (bytes, MIME e tamanho),
 * com os erros já no formato do C9.
 */
import { urlAssinada } from '#core/armazenamento/armazenamento.js';
import { normalizarMime } from '#core/armazenamento/tipos.js';
import { AppError } from '#core/errors/app-error.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { GRAPH_API } from '../constants.js';
import { TETO_DO_ARMAZENAMENTO_BYTES } from './constants.js';
import { erroDoCanal } from './erro-do-canal.js';

/**
 * O adaptador lê o arquivo do tenant do pedido pelo C5 e o entrega à Meta por
 * upload (decisão 5 do C9, opção (a)). A leitura usa o ator `sistema`: até a
 * decisão 5 ser fechada com o Dev A, o gancho `autorizarArquivo` do
 * atendimento só libera `origem: 'usuario'` e a leitura falha com
 * `midia_invalida` (`codigoExterno: 'arquivo_sem_permissao'`). Quando o
 * gancho (ou uma leitura interna do C5) liberar, só este arquivo muda.
 *
 * - Arquivo de outro tenant, inexistente, indisponível ou fora da retenção:
 *   `midia_invalida` (o C5 responde 404 nos três casos).
 * - Armazenamento fora do ar: `rede` (a mensagem com certeza não saiu).
 */

const ORIGEM_DO_ATOR = 'sistema';
/** O ator `sistema` não tem pessoa; o papel é só para o formato do `Ator`. */
const PAPEL_DO_ATOR = 'BOT';

/**
 * @param {unknown} erro
 * @returns {never}
 */
function relancarErroDoArmazenamento(erro) {
  if (erro instanceof AppError && erro.statusCode === HTTP_STATUS.FORBIDDEN) {
    throw erroDoCanal('midia_invalida', { codigoExterno: 'arquivo_sem_permissao' });
  }

  if (erro instanceof AppError && erro.statusCode < HTTP_STATUS.INTERNAL_SERVER_ERROR) {
    throw erroDoCanal('midia_invalida', { codigoExterno: 'arquivo_indisponivel' });
  }

  throw erroDoCanal('rede', { codigoExterno: 'armazenamento_indisponivel' });
}

/**
 * Baixa os bytes pela URL assinada (vida curta, nunca guardada).
 *
 * @param {string} url
 */
async function baixar(url) {
  let resposta;

  try {
    resposta = await globalThis.fetch(url, {
      signal: globalThis.AbortSignal.timeout(GRAPH_API.TIMEOUT_MS),
    });
  } catch {
    throw erroDoCanal('rede', { codigoExterno: 'armazenamento_indisponivel' });
  }

  if (!resposta.ok) {
    const codigo = resposta.status >= HTTP_STATUS.INTERNAL_SERVER_ERROR ? 'rede' : 'midia_invalida';

    throw erroDoCanal(codigo, { codigoExterno: `armazenamento_http_${resposta.status}` });
  }

  const declarado = Number(resposta.headers.get('content-length'));

  if (Number.isFinite(declarado) && declarado > TETO_DO_ARMAZENAMENTO_BYTES) {
    throw erroDoCanal('midia_invalida', { campo: 'tamanho' });
  }

  const conteudo = new Uint8Array(await resposta.arrayBuffer());

  return { conteudo, mime: normalizarMime(resposta.headers.get('content-type')) };
}

/**
 * @param {{ tenantId: string, arquivoId: string }} pedido
 * @returns {Promise<{ mime: string, tamanho: number, conteudo: Uint8Array }>}
 */
export async function lerArquivoDeSaida({ tenantId, arquivoId }) {
  let url;

  try {
    ({ url } = await urlAssinada({
      tenantId,
      arquivoId,
      ator: { tenantId, usuarioId: '', papel: PAPEL_DO_ATOR, origem: ORIGEM_DO_ATOR },
    }));
  } catch (erro) {
    relancarErroDoArmazenamento(erro);
  }

  const { conteudo, mime } = await baixar(url);

  return { mime, tamanho: conteudo.byteLength, conteudo };
}
