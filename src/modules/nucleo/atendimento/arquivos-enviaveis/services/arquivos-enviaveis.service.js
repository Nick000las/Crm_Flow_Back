/**
 * @file SERVICE: a biblioteca de arquivos enviáveis (S2-D01): envio (upload com validação por
 * assinatura e limites), lista com o uso do espaço, edição, arquivar/reativar, remoção, URL de
 * leitura curta e envio manual de um arquivo da biblioteca numa conversa.
 * @layer service
 */
import { createHash } from 'node:crypto';

import { excluirArquivo, guardarArquivo, urlAssinada } from '#core/armazenamento/armazenamento.js';
import { AppError, erroNaoEncontrado } from '#core/errors/app-error.js';
import { TIPOS_DE_SAIDA } from '#modules/nucleo/atendimento/canais/constants.js';
import { MODULO_ATENDIMENTO, TIPOS_DE_ENVIO } from '#modules/nucleo/atendimento/constants.js';
import { buscarConversaParaEnvio } from '#modules/nucleo/atendimento/envio/adapters/envio.repository.js';
import { motivoDoErro } from '#modules/nucleo/atendimento/envio/motivo-do-erro.js';
import { enviarMensagem } from '#modules/nucleo/atendimento/envio/services/envio.service.js';
import { podeVerConversa } from '#modules/nucleo/atendimento/inbox/visibilidade.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';
import { uuidSchema } from '#shared/validators/index.js';

import {
  atualizarArquivoEnviavel,
  buscarArquivoEnviavel,
  buscarIdPorHash,
  inserirArquivoEnviavel,
  listarArquivosEnviaveis,
  listarAuditoriaDaBiblioteca,
  medirBiblioteca,
  removerArquivoEnviavel,
} from '../adapters/arquivos-enviaveis.repository.js';
import {
  ESTADOS_DO_ARQUIVO_ENVIAVEL,
  LIMITES_DOS_ARQUIVOS_ENVIAVEIS as LIMITES,
  MENSAGENS_DA_BIBLIOTECA as MENSAGENS,
  MIMES_DA_BIBLIOTECA,
  MOTIVOS_DA_BIBLIOTECA as MOTIVOS,
  PREFIXO_DO_LOG,
  TIPOS_DE_ARQUIVO_ENVIAVEL,
} from '../constants.js';
import {
  detectarTipoDoArquivo,
  nomeDeExibicao,
  nomeParaOEnvio,
  quandoEnviarValido,
  tagsValidas,
} from '../deteccao.js';

/**
 * Regras (RESP-12):
 *
 * - O tipo vem dos bytes (`detectarTipoDoArquivo`); o C5 confere a assinatura de novo ao guardar.
 *   Antivírus está fora do escopo: o conteúdo só é conferido por assinatura, tipo e tamanho
 *   (documentado em `docs/produto/atendimento-arquivos-enviaveis.md`).
 * - Limites por tenant: 50 arquivos e 200 MB (arquivados contam; só remover libera). O mesmo
 *   conteúdo (SHA-256) não entra duas vezes: 409 com o id do que já existe.
 * - Os bytes ficam no C5 (bucket privado). A tela e o envio manual nunca recebem o `arquivoId`
 *   do C5; a leitura é por URL assinada curta, gerada aqui depois de conferir o item no tenant.
 * - Remover apaga o item; os bytes só saem do C5 se nenhuma mensagem os usou (senão a mídia da
 *   conversa antiga continuaria sumindo).
 * - Logs só com ids e códigos.
 *
 * @typedef {import('../adapters/arquivos-enviaveis.repository.js').ArquivoEnviavel} ArquivoEnviavel
 */

const erroNaoAchou = () => erroNaoEncontrado(MENSAGENS.NAO_ENCONTRADO);

/** @param {unknown} id */
function validarId(id) {
  if (!uuidSchema.safeParse(id).success) {
    throw erroNaoAchou();
  }
}

/**
 * O item como a API devolve (sem o `arquivoId` do C5).
 *
 * @param {ArquivoEnviavel} item
 */
export function arquivoEnviavelParaApi(item) {
  return {
    id: item.id,
    nome: item.nome,
    quandoEnviar: item.quandoEnviar,
    tipo: item.tipo,
    mime: item.mime,
    tamanhoBytes: item.tamanhoBytes,
    tags: item.tags,
    estado: item.estado,
    arquivadoEm: item.arquivadoEm,
    criadoEm: item.criadoEm,
    atualizadoEm: item.atualizadoEm,
  };
}

/** Os limites que a tela mostra. */
export function limitesDaBiblioteca() {
  return {
    arquivos: LIMITES.ARQUIVOS_POR_TENANT,
    espacoBytes: LIMITES.ESPACO_POR_TENANT_BYTES,
    tamanhoPorTipoBytes: LIMITES.TAMANHO_POR_TIPO_BYTES,
    tamanhoMaximoDoUploadBytes: LIMITES.TAMANHO_MAXIMO_DO_UPLOAD_BYTES,
    mimes: MIMES_DA_BIBLIOTECA,
    quandoMaximo: LIMITES.QUANDO_MAXIMO,
    tagsMaximas: LIMITES.TAGS_MAXIMAS,
  };
}

/**
 * @param {string} motivo
 * @param {string | undefined} [existenteId]
 */
function erroDeLimite(motivo, existenteId) {
  const mensagem =
    {
      [MOTIVOS.LIMITE_DE_ARQUIVOS]: MENSAGENS.LIMITE_DE_ARQUIVOS,
      [MOTIVOS.LIMITE_DE_ESPACO]: MENSAGENS.LIMITE_DE_ESPACO,
      [MOTIVOS.DUPLICADO]: MENSAGENS.DUPLICADO,
    }[motivo] ?? MENSAGENS.NAO_ENCONTRADO;

  return new AppError({
    statusCode: HTTP_STATUS.CONFLICT,
    code: ERROR_CODES.RESOURCE_CONFLICT,
    message: mensagem,
    details: { motivo, ...(existenteId ? { arquivoId: existenteId } : {}) },
  });
}

/**
 * Antes de subir ao C5: limites e duplicado, só para recusar cedo (a conferência que vale é a do
 * INSERT, sob lock).
 *
 * @param {string} tenantId
 * @param {number} tamanho
 * @param {string} hash
 */
async function conferirAntes(tenantId, tamanho, hash) {
  const existente = await buscarIdPorHash(tenantId, hash);

  if (existente) {
    throw erroDeLimite(MOTIVOS.DUPLICADO, existente);
  }

  const uso = await medirBiblioteca(tenantId);

  if (uso.total >= LIMITES.ARQUIVOS_POR_TENANT) {
    throw erroDeLimite(MOTIVOS.LIMITE_DE_ARQUIVOS);
  }

  if (uso.bytes + tamanho > LIMITES.ESPACO_POR_TENANT_BYTES) {
    throw erroDeLimite(MOTIVOS.LIMITE_DE_ESPACO);
  }
}

/**
 * Envio de um arquivo para a biblioteca (multipart já lido pelo controller).
 *
 * @param {{
 *   tenantId: string, usuarioId: string | null,
 *   arquivo: { buffer: Buffer, nome?: string },
 *   nome?: unknown, quandoEnviar?: unknown, tags?: unknown,
 * }} envio
 */
export async function enviarParaABiblioteca({
  tenantId,
  usuarioId,
  arquivo,
  nome,
  quandoEnviar,
  tags,
}) {
  const { mime, tipo } = detectarTipoDoArquivo(arquivo.buffer, arquivo.nome);
  const nomeFinal = nomeDeExibicao(nome, arquivo.nome);
  const quando = quandoEnviarValido(quandoEnviar);
  const tagsFinais = tagsValidas(tags);
  const hash = createHash('sha256').update(arquivo.buffer).digest('hex');

  await conferirAntes(tenantId, arquivo.buffer.length, hash);

  const { arquivoId, estado } = await guardarArquivo({
    tenantId,
    modulo: MODULO_ATENDIMENTO,
    mime,
    nome: arquivo.nome,
    buffer: arquivo.buffer,
  });

  if (estado !== 'disponivel') {
    await excluirArquivo({ tenantId, arquivoId });

    throw new AppError({
      statusCode: HTTP_STATUS.SERVICE_UNAVAILABLE,
      code: ERROR_CODES.EXTERNAL_SERVICE_UNAVAILABLE,
      message: MENSAGENS.ARMAZENAMENTO_INDISPONIVEL,
    });
  }

  let resultado;

  try {
    resultado = await inserirArquivoEnviavel(
      tenantId,
      {
        arquivoId,
        nome: nomeFinal,
        quandoEnviar: quando,
        tipo,
        mime,
        tamanhoBytes: arquivo.buffer.length,
        hash,
        tags: tagsFinais,
        criadoPor: usuarioId,
      },
      { arquivos: LIMITES.ARQUIVOS_POR_TENANT, espacoBytes: LIMITES.ESPACO_POR_TENANT_BYTES },
    );
  } catch (erro) {
    await excluirArquivo({ tenantId, arquivoId });

    throw erro;
  }

  if (!('item' in resultado)) {
    // Perdeu a corrida (limite ou duplicado): não deixa o original órfão.
    await excluirArquivo({ tenantId, arquivoId });

    throw erroDeLimite(
      resultado.motivo,
      resultado.motivo === MOTIVOS.DUPLICADO
        ? ((await buscarIdPorHash(tenantId, hash)) ?? undefined)
        : undefined,
    );
  }

  return arquivoEnviavelParaApi(resultado.item);
}

/**
 * A lista, os limites e o uso. `estado`: `ativo`, `arquivado` ou todos.
 *
 * @param {string} tenantId
 * @param {{ estado?: string | null }} [filtro]
 */
export async function listarBiblioteca(tenantId, { estado = null } = {}) {
  const [itens, uso] = await Promise.all([
    listarArquivosEnviaveis(tenantId, { estado }),
    medirBiblioteca(tenantId),
  ]);

  return {
    itens: itens.map(arquivoEnviavelParaApi),
    uso: { arquivos: uso.total, ativos: uso.ativos, espacoBytes: uso.bytes },
    limites: limitesDaBiblioteca(),
  };
}

/**
 * @param {string} tenantId
 * @param {string} id
 */
export async function obterArquivoEnviavel(tenantId, id) {
  validarId(id);

  const item = await buscarArquivoEnviavel(tenantId, id);

  if (!item) {
    throw erroNaoAchou();
  }

  return arquivoEnviavelParaApi(item);
}

/**
 * @param {string} tenantId
 * @param {string} usuarioId
 * @param {string} id
 * @param {{ nome?: unknown, quandoEnviar?: unknown, tags?: unknown, estado?: string }} mudancas
 */
export async function editarArquivoEnviavel(tenantId, usuarioId, id, mudancas) {
  validarId(id);

  /** @type {{ nome?: string, quandoEnviar?: string, tags?: string[], estado?: string }} */
  const limpas = {};

  if (mudancas.nome !== undefined) {
    limpas.nome = nomeDeExibicao(mudancas.nome, null);
  }

  if (mudancas.quandoEnviar !== undefined) {
    limpas.quandoEnviar = quandoEnviarValido(mudancas.quandoEnviar);
  }

  if (mudancas.tags !== undefined) {
    limpas.tags = tagsValidas(mudancas.tags);
  }

  if (mudancas.estado !== undefined) {
    limpas.estado = mudancas.estado;
  }

  const item = await atualizarArquivoEnviavel(tenantId, id, limpas, usuarioId);

  if (!item) {
    throw erroNaoAchou();
  }

  return arquivoEnviavelParaApi(item);
}

/**
 * Remove da biblioteca. Os bytes saem do C5 só se nenhuma mensagem os usou.
 *
 * @param {string} tenantId
 * @param {string} usuarioId
 * @param {string} id
 */
export async function removerDaBiblioteca(tenantId, usuarioId, id) {
  validarId(id);

  const removido = await removerArquivoEnviavel(tenantId, id, usuarioId);

  if (!removido) {
    throw erroNaoAchou();
  }

  if (removido.mensagens === 0) {
    await excluirArquivo({ tenantId, arquivoId: removido.item.arquivoId });
  }

  return { id, bytesApagados: removido.mensagens === 0 };
}

/**
 * A trilha da biblioteca para o dono ver quem enviou, editou, arquivou e removeu.
 *
 * @param {string} tenantId
 * @param {{ arquivoEnviavelId?: string | null }} [filtro]
 */
export async function auditoriaDaBiblioteca(tenantId, { arquivoEnviavelId = null } = {}) {
  if (arquivoEnviavelId) {
    validarId(arquivoEnviavelId);
  }

  return { itens: await listarAuditoriaDaBiblioteca(tenantId, { arquivoEnviavelId }) };
}

/**
 * URL assinada curta (C5, no máximo 300 s) para abrir o arquivo na tela. A permissão é a da
 * rota (DONO ou OPERADOR do tenant) e o item tem de existir no tenant; assina com o ator
 * `sistema`, que só nasce no servidor.
 *
 * @param {string} tenantId
 * @param {string} id
 */
export async function urlDoArquivoEnviavel(tenantId, id) {
  validarId(id);

  const item = await buscarArquivoEnviavel(tenantId, id);

  if (!item) {
    throw erroNaoAchou();
  }

  const { url, expiraEm } = await urlAssinada({
    tenantId,
    arquivoId: item.arquivoId,
    ator: { tenantId, usuarioId: '', papel: 'BOT', origem: 'sistema' },
  });

  return { url, expiraEm, nome: item.nome, mime: item.mime };
}

/**
 * A mensagem de mídia do C9 para um item da biblioteca. O nome vai só como `nomeDoArquivo` de
 * documento; legenda não: nome e texto do dono são dado, e o áudio nem aceita legenda.
 *
 * @param {ArquivoEnviavel} item
 */
export function mensagemDoArquivoEnviavel(item) {
  return {
    tipo: TIPOS_DE_SAIDA.MIDIA,
    midia: item.tipo,
    arquivoId: item.arquivoId,
    ...(item.tipo === TIPOS_DE_ARQUIVO_ENVIAVEL.DOCUMENTO
      ? { nomeDoArquivo: nomeParaOEnvio(item.nome, item.mime) }
      : {}),
  };
}

/**
 * Envio manual da biblioteca pela equipe. A conversa tem de existir no tenant e ser visível a
 * quem envia (404 se não); o arquivo tem de ser do tenant e estar ativo (404/409). O envio é o
 * normal (`enviarMensagem`): fila, janela de 24 h (fora dela, 422 `JANELA_FECHADA`), canal.
 *
 * @param {{ tenantId: string, usuarioId: string, papel: string, conversaId: string,
 *   arquivoEnviavelId: string }} pedido
 */
export async function enviarDaBiblioteca({
  tenantId,
  usuarioId,
  papel,
  conversaId,
  arquivoEnviavelId,
}) {
  validarId(arquivoEnviavelId);

  const leitor = { usuarioId, papel };
  const conversa = uuidSchema.safeParse(conversaId).success
    ? await buscarConversaParaEnvio(tenantId, conversaId)
    : null;

  if (!conversa || !podeVerConversa(leitor, conversa)) {
    throw erroNaoEncontrado('Conversa não encontrada');
  }

  const item = await buscarArquivoEnviavel(tenantId, arquivoEnviavelId);

  if (!item) {
    throw erroNaoAchou();
  }

  if (item.estado !== ESTADOS_DO_ARQUIVO_ENVIAVEL.ATIVO) {
    throw new AppError({
      statusCode: HTTP_STATUS.CONFLICT,
      code: ERROR_CODES.RESOURCE_CONFLICT,
      message: MENSAGENS.ARQUIVADO,
      details: { motivo: 'arquivado' },
    });
  }

  // Sem `leitor` no envio: a regra "arquivo já usado em conversa que a pessoa não vê" é de mídia
  // enviada pelo atendente; aqui o arquivo é da biblioteca, de todos, e a conversa foi conferida.
  const resultado = await enviarMensagem({
    tenantId,
    conversaId: conversa.id,
    mensagem: mensagemDoArquivoEnviavel(item),
    tipoEnvio: TIPOS_DE_ENVIO.MANUAL,
    usuarioId,
  });

  console.info(
    `${PREFIXO_DO_LOG} arquivo ${item.id} enviado (conversa ${conversa.id}, mensagem ${resultado.mensagemId}, por ${usuarioId})`,
  );

  return { ...resultado, erroMotivo: motivoDoErro(resultado.erroCodigo) };
}
