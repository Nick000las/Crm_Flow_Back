/**
 * @file Download e armazenamento privado de mídias recebidas via WhatsApp.
 */
import { UnrecoverableError } from 'bullmq';

import { excluirArquivo, guardarArquivo } from '#core/armazenamento/armazenamento.js';
import { TETO_POR_ARQUIVO_BYTES, TIPOS_ACEITOS } from '#core/armazenamento/constants.js';
import { normalizarMime } from '#core/armazenamento/tipos.js';
import { AppError } from '#core/errors/app-error.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { buscarTokenCifradoDoCanal } from '../adapters/canais.repository.js';
import {
  enfileirarLeituraDeDocumento,
  enfileirarLeituraDeImagem,
  enfileirarTranscricao,
} from '../adapters/filas.repository.js';
import {
  abrirDownloadDaMidia,
  buscarMetadadosDaMidia,
  ErroDaGraph,
} from '../adapters/graph-api.provider.js';
import {
  buscarMidiaDaMensagem,
  gravarArquivoDaMensagem,
  marcarMidiaIndisponivel,
} from '../adapters/midia.repository.js';
import { ERROS_DA_MENSAGEM, GRAPH_API, MODULO_ATENDIMENTO } from '../constants.js';
import { decifrarTokenDoCanal } from './canal-token.service.js';

/**
 * Download da mídia de uma mensagem recebida (B6), no worker da fila
 * `atendimento-midia`. A mensagem já está gravada; aqui só se busca o
 * arquivo na Meta e se guarda pelo armazenamento do core (C5).
 *
 * - Idempotente: mensagem que já tem arquivo (ou já ficou indisponível) não
 *   faz nada.
 * - Falha final (tipo fora da lista, acima do teto, recusa do armazenamento,
 *   canal sem token, URL sem https) ou a última tentativa falhada:
 *   `erro_codigo = 'midia_indisponivel'` e `arquivo_id` nulo. A falha final
 *   sai como `UnrecoverableError`, para o BullMQ não tentar de novo.
 * - Rede, timeout, 429 e 5xx relançam: o BullMQ tenta de novo com espera
 *   crescente.
 * - Cota estourada não é falha: o armazenamento devolve o arquivo
 *   `indisponivel` e a mensagem aponta para ele.
 * - Log só com ids e códigos.
 */

const PREFIXO_DO_LOG = '[atendimento]';
const TIPO_AUDIO = 'audio';
const TIPO_IMAGEM = 'imagem';
const TIPO_DOCUMENTO = 'documento';

/** Falha que não melhora tentando de novo. */
class FalhaFinal extends Error {
  /** @param {string} codigo */
  constructor(codigo) {
    super(codigo);
    this.name = 'FalhaFinal';
    this.codigo = codigo;
  }
}

/** @param {unknown} erro */
function codigoDoErro(erro) {
  if (erro instanceof FalhaFinal || erro instanceof ErroDaGraph) {
    return erro.codigo;
  }

  if (erro instanceof AppError) {
    return erro.code;
  }

  const { name } = /** @type {{ name?: unknown }} */ (erro ?? {});

  return typeof name === 'string' && name ? name : 'erro';
}

/**
 * MIME que o armazenamento aceita, com a extensão do nome neutro; senão
 * falha final.
 *
 * @param {unknown} mimeDaGraph
 * @param {string | null} mimeDoWebhook
 */
function tipoAceito(mimeDaGraph, mimeDoWebhook) {
  const mime = normalizarMime(mimeDaGraph) || normalizarMime(mimeDoWebhook);

  if (!Object.hasOwn(TIPOS_ACEITOS, mime)) {
    throw new FalhaFinal('tipo_nao_aceito');
  }

  return { mime, extensao: TIPOS_ACEITOS[mime].extensoes[0] };
}

/** @param {unknown} tamanho */
function conferirTamanho(tamanho) {
  if (typeof tamanho === 'number' && tamanho > TETO_POR_ARQUIVO_BYTES) {
    throw new FalhaFinal('acima_do_teto');
  }
}

/** @param {unknown} url */
function urlHttps(url) {
  if (typeof url !== 'string') {
    throw new FalhaFinal('sem_url');
  }

  let endereco;

  try {
    endereco = new URL(url);
  } catch {
    throw new FalhaFinal('url_invalida');
  }

  if (endereco.protocol !== GRAPH_API.PROTOCOLO_ACEITO) {
    throw new FalhaFinal('url_sem_https');
  }

  return endereco.toString();
}

/**
 * Busca na Meta e guarda; devolve o id do arquivo.
 *
 * @param {{ tenantId: string, canalId: string, mensagemId: string, mediaId: string, mime: string | null }} dados
 * @param {string} graphUrl
 */
async function buscarEGuardar({ tenantId, canalId, mensagemId, mediaId, mime }, graphUrl) {
  const cifrado = await buscarTokenCifradoDoCanal(tenantId, canalId);

  if (!cifrado) {
    throw new FalhaFinal('canal_sem_token');
  }

  const token = decifrarTokenDoCanal(cifrado);

  const metadados = await buscarMetadadosDaMidia({ graphUrl, mediaId, token });
  const tipo = tipoAceito(metadados.mimeType, mime);

  conferirTamanho(metadados.tamanho);

  const url = urlHttps(metadados.url);

  const download = await abrirDownloadDaMidia({ url, token });

  try {
    conferirTamanho(download.tamanho);
  } catch (erro) {
    download.stream.destroy();

    throw erro;
  }

  try {
    const { arquivoId } = await guardarArquivo({
      tenantId,
      modulo: MODULO_ATENDIMENTO,
      mime: tipo.mime,
      nome: `${mensagemId}.${tipo.extensao}`,
      stream: download.stream,
    });

    return arquivoId;
  } catch (erro) {
    download.stream.destroy();

    // Recusa do armazenamento (tipo, extensão, teto, assinatura): não melhora.
    if (erro instanceof AppError && erro.statusCode === HTTP_STATUS.BAD_REQUEST) {
      throw new FalhaFinal('arquivo_recusado');
    }

    throw erro;
  }
}

/**
 * Áudio guardado: enfileira a transcrição (S1-C05); imagem (S2-D05) e documento (S3-F04): a leitura.
 * Idempotente pelo `jobId` e pelo próprio job (que não refaz o que já tem texto). Falhar em enfileirar
 * relança: o job de mídia repete e cai em `ja_resolvida`, que enfileira de novo.
 *
 * @param {string} tenantId
 * @param {string} mensagemId
 * @param {string | undefined} tipo
 */
async function enfileirarLeituraDaMidia(tenantId, mensagemId, tipo) {
  if (tipo === TIPO_AUDIO) {
    await enfileirarTranscricao({ tenantId, mensagemId });
  }

  // Imagem guardada (S2-D05): o job confere a chave do tenant (padrão desligada) e os limites.
  if (tipo === TIPO_IMAGEM) {
    await enfileirarLeituraDeImagem({ tenantId, mensagemId });
  }

  // Documento guardado (S3-F04): idem, com a chave dos documentos.
  if (tipo === TIPO_DOCUMENTO) {
    await enfileirarLeituraDeDocumento({ tenantId, mensagemId });
  }
}

/**
 * @param {{ tenantId: string, canalId: string, mensagemId: string, mediaId: string, mime: string | null }} dados
 *   o job da fila `atendimento-midia`
 * @param {{ graphUrl: string, tentativaFinal?: boolean }} opcoes
 *   `tentativaFinal`: esta é a última tentativa do job
 * @returns {Promise<{ resultado: 'baixada' | 'ja_resolvida' | 'mensagem_ausente', arquivoId?: string }>}
 */
export async function baixarMidia(dados, { graphUrl, tentativaFinal = false }) {
  const { tenantId, mensagemId } = dados;
  const atual = await buscarMidiaDaMensagem(tenantId, mensagemId);

  if (!atual) {
    return { resultado: 'mensagem_ausente' };
  }

  if (atual.arquivoId || atual.erroCodigo === ERROS_DA_MENSAGEM.MIDIA_INDISPONIVEL) {
    if (atual.arquivoId) {
      await enfileirarLeituraDaMidia(tenantId, mensagemId, atual.tipo);
    }

    return { resultado: 'ja_resolvida' };
  }

  try {
    const arquivoId = await buscarEGuardar(dados, graphUrl);

    if (!(await gravarArquivoDaMensagem(tenantId, mensagemId, arquivoId))) {
      // A mensagem ganhou arquivo ou ficou indisponível durante o download
      // (ex.: a pessoa foi anonimizada, C4): o arquivo novo não fica órfão.
      await excluirArquivo({ tenantId, arquivoId });

      return { resultado: 'ja_resolvida' };
    }

    await enfileirarLeituraDaMidia(tenantId, mensagemId, atual.tipo);

    return { resultado: 'baixada', arquivoId };
  } catch (erro) {
    const final = erro instanceof FalhaFinal || (erro instanceof ErroDaGraph && !erro.transitorio);
    const codigo = codigoDoErro(erro);

    if (final || tentativaFinal) {
      await marcarMidiaIndisponivel(tenantId, mensagemId);

      console.warn(
        `${PREFIXO_DO_LOG} mídia da mensagem ${mensagemId} (tenant ${tenantId}) indisponível: ${codigo}`,
      );
    }

    if (final) {
      throw new UnrecoverableError(codigo);
    }

    throw erro;
  }
}
