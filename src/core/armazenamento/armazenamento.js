/**
 * @file Serviço compartilhado de armazenamento privado de arquivos (upload, URL assinada, exclusão e resumo).
 */
import { randomUUID } from 'node:crypto';

import { loadEnv } from '#core/config/env.js';
import { sendPlatformEmail, smtpConfigurado } from '#core/email/smtp.js';
import { AppError, erroDeValidacao, erroNaoEncontrado } from '#core/errors/app-error.js';
import { autorizadorDeArquivo } from '#core/registry/modules.js';
import { HTTP_STATUS, TIME_UNITS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';
import { uuidSchema } from '#shared/validators/index.js';

import {
  buscarArquivo,
  concluirExclusao,
  contarObjetosNoProvedor,
  emailsDosMasterAtivos,
  inserirArquivo,
  listarExclusoesPendentes,
  listarExclusoesPendentesDoTenant,
  listarIdsAtivos,
  marcarExcluido,
  reservarAlerta,
  totalUsado,
  usoPorTenant,
} from './armazenamento.repository.js';
import {
  ALERTA_DE_COTA,
  BASE_DECIMAL,
  BYTES_POR_GB,
  CEM_POR_CENTO,
  COTA_PADRAO_BYTES,
  DISPOSICOES,
  ESTADOS_DO_ARQUIVO,
  EXCLUSAO_PENDENTE,
  LOTE_DE_EXCLUSAO,
  MOTIVOS_DE_INDISPONIVEL,
  TTL_URL,
} from './constants.js';
import { provedorDoAmbiente } from './provedores/s3.js';
import {
  conferirAssinatura,
  definicaoDoTipo,
  disposicaoDoMime,
  lerConteudo,
  validarExtensao,
  validarMime,
  validarTamanho,
} from './tipos.js';

/**
 * Armazenamento privado de arquivos (C5, docs/bot/contratos.md). Do core, para
 * qualquer módulo; o primeiro consumidor é o atendimento (mídia da conversa).
 *
 * - Bucket privado; a chave do objeto é `tenantId/modulo/arquivoId`, sem nome
 *   original. Leitura só por URL assinada, depois de o módulo dono autorizar.
 * - `guardarArquivo` nunca lança por causa do provedor ou da cota: o arquivo
 *   fica `indisponivel`, com o motivo. Só tipo ou tamanho inválido lança (400).
 * - O uso é registrado por tenant, na mesma transação do arquivo. Aos 80% e aos
 *   100% da cota total, os MASTER ativos recebem um e-mail (um por nível e por
 *   dia); sem SMTP, só log.
 * - Os logs levam ids e códigos, nunca nome de arquivo nem dado pessoal.
 *
 * @typedef {import('./provedores/s3.js').ProvedorDeArquivos} ProvedorDeArquivos
 * @typedef {import('#core/types/module.js').Ator} Ator
 * @typedef {Partial<ReturnType<typeof loadEnv>>} ConfigDoArmazenamento
 */

/** @type {{ config: ConfigDoArmazenamento, provedor: ProvedorDeArquivos | null, cotaBytes: number, agora: () => number } | null} */
let estadoAtual = null;

/** Tamanho máximo de `arquivos.modulo` (migration 0054). */
const MAX_MODULO = 64;

/**
 * Configura o armazenamento ao subir o processo (servidor e workers). O
 * provedor vem do ambiente (`STORAGE_*`); os testes injetam o S3 falso por
 * `provedor`. `provedor: null` força "sem provedor". `agora` é o relógio (ms),
 * injetável nos testes; o padrão é `Date.now`.
 *
 * @param {{ config?: ConfigDoArmazenamento, provedor?: ProvedorDeArquivos | null, agora?: () => number }} [opcoes]
 */
export function configurarArmazenamento({ config = {}, provedor, agora = Date.now } = {}) {
  estadoAtual = {
    config,
    provedor: provedor === undefined ? provedorDoAmbiente(config) : provedor,
    cotaBytes: config.STORAGE_COTA_BYTES ?? COTA_PADRAO_BYTES,
    agora,
  };
}

/**
 * Sem `configurarArmazenamento`, lê o ambiente na primeira chamada. Ambiente
 * inválido não derruba quem guarda: fica sem provedor e loga.
 */
function estado() {
  if (estadoAtual) {
    return estadoAtual;
  }

  try {
    configurarArmazenamento({ config: loadEnv() });
  } catch {
    console.error('[armazenamento] configuração de ambiente inválida: seguindo sem provedor');
    configurarArmazenamento({ config: {}, provedor: null });
  }

  return /** @type {NonNullable<typeof estadoAtual>} */ (estadoAtual);
}

/** Código do erro para log: nome e status HTTP, nunca a mensagem. @param {unknown} erro */
function codigoDoErro(erro) {
  const { name, $metadata } =
    /** @type {{ name?: unknown, $metadata?: { httpStatusCode?: unknown } }} */ (erro ?? {});
  const nome = typeof name === 'string' && name ? name : 'Erro';
  const status = $metadata?.httpStatusCode;

  return status === undefined ? nome : `${nome}/${status}`;
}

/** @param {unknown} valor */
const ehUuid = (valor) => uuidSchema.safeParse(valor).success;

/**
 * @param {string} tenantId
 * @param {string} modulo
 * @param {string} arquivoId
 */
export function chaveDoObjeto(tenantId, modulo, arquivoId) {
  return `${tenantId}/${modulo}/${arquivoId}`;
}

/**
 * @param {{ tenantId: unknown, modulo: unknown, tamanho: unknown, retencaoDias: unknown }} entrada
 */
function validarEntrada({ tenantId, modulo, tamanho, retencaoDias }) {
  if (!ehUuid(tenantId)) {
    throw erroDeValidacao('tenantId', 'Tenant inválido.');
  }

  if (typeof modulo !== 'string' || !/^[a-z0-9_-]+$/.test(modulo) || modulo.length > MAX_MODULO) {
    throw erroDeValidacao('modulo', 'Módulo inválido.');
  }

  if (tamanho !== undefined && tamanho !== null) {
    if (typeof tamanho !== 'number' || !Number.isFinite(tamanho) || tamanho < 0) {
      throw erroDeValidacao('tamanho', 'Tamanho inválido.');
    }

    validarTamanho(tamanho);
  }

  if (retencaoDias !== undefined && retencaoDias !== null) {
    if (!Number.isInteger(retencaoDias) || /** @type {number} */ (retencaoDias) <= 0) {
      throw erroDeValidacao('retencaoDias', 'Retenção inválida: use um número inteiro de dias.');
    }
  }
}

/**
 * Guarda um arquivo: valida tipo, tamanho e assinatura, confere a cota, envia
 * ao provedor e grava a linha (e o uso). O `tamanho` informado só serve para
 * recusar cedo: vale o contado na leitura. `tiposSobPedido` libera, só nesta
 * chamada, MIMEs de `TIPOS_SOB_PEDIDO` (DOCX e TXT da base de conhecimento).
 *
 * @param {{
 *   tenantId: string, modulo: string, mime: string, tamanho?: number, nome?: string,
 *   stream?: AsyncIterable<Uint8Array | string>, buffer?: Uint8Array, retencaoDias?: number,
 *   tiposSobPedido?: readonly string[],
 * }} entrada
 * @returns {Promise<{ arquivoId: string, estado: string }>}
 */
export async function guardarArquivo(entrada) {
  const { tenantId, modulo, mime, tamanho, nome, stream, buffer, retencaoDias, tiposSobPedido } =
    entrada ?? {};

  validarEntrada({ tenantId, modulo, tamanho, retencaoDias });

  const tipo = validarMime(mime, tiposSobPedido ?? []);

  validarExtensao(tipo, nome);

  const conteudo = await lerConteudo({ buffer, stream });

  conferirAssinatura(tipo, conteudo);

  const arquivoId = randomUUID();
  const chave = chaveDoObjeto(tenantId, modulo, arquivoId);
  const { provedor, cotaBytes } = estado();

  /** @type {string | null} */
  let motivo = null;
  /** @type {number | null} */
  let usado = null;

  if (!provedor) {
    motivo = MOTIVOS_DE_INDISPONIVEL.SEM_PROVEDOR;
  } else {
    usado = await totalUsado();

    if (usado >= cotaBytes) {
      motivo = MOTIVOS_DE_INDISPONIVEL.COTA_ESTOURADA;
    } else {
      try {
        await provedor.enviar({ chave, mime: tipo, corpo: conteudo, tamanho: conteudo.length });
      } catch (erro) {
        motivo = MOTIVOS_DE_INDISPONIVEL.FALHA_PROVEDOR;

        console.error(
          `[armazenamento] envio do arquivo ${arquivoId} (tenant ${tenantId}) falhou: ${codigoDoErro(erro)}`,
        );
      }
    }
  }

  const estadoFinal = motivo ? ESTADOS_DO_ARQUIVO.INDISPONIVEL : ESTADOS_DO_ARQUIVO.DISPONIVEL;

  try {
    await inserirArquivo({
      id: arquivoId,
      tenantId,
      modulo,
      mime: tipo,
      tamanhoBytes: conteudo.length,
      chave,
      estado: estadoFinal,
      motivo,
      retencaoDias: retencaoDias ?? null,
    });
  } catch (erro) {
    // O objeto foi enviado mas a linha não gravou: não deixa órfão.
    if (provedor && estadoFinal === ESTADOS_DO_ARQUIVO.DISPONIVEL) {
      await apagarNoProvedor(provedor, chave, arquivoId);
    }

    throw erro;
  }

  if (motivo) {
    console.warn(
      `[armazenamento] arquivo ${arquivoId} (tenant ${tenantId}) indisponível: ${motivo}`,
    );
  }

  if (usado !== null) {
    const usadoAgora =
      estadoFinal === ESTADOS_DO_ARQUIVO.DISPONIVEL ? usado + conteudo.length : usado;

    await alertarSemLancar(usadoAgora);
  }

  return { arquivoId, estado: estadoFinal };
}

/**
 * `Content-Disposition` da leitura: `inline` para mídia, anexo com nome neutro
 * (o id e a extensão do tipo) para documento.
 *
 * @param {string} arquivoId
 * @param {string} mime
 */
function cabecalhoDeDisposicao(arquivoId, mime) {
  const disposicao = disposicaoDoMime(mime);

  if (disposicao === DISPOSICOES.INLINE) {
    return disposicao;
  }

  const extensao = definicaoDoTipo(mime)?.extensoes[0] ?? 'bin';

  return `${disposicao}; filename="${arquivoId}.${extensao}"`;
}

/**
 * TTL da URL: inteiro positivo, limitado ao máximo (300 s).
 *
 * @param {unknown} ttlSegundos
 */
function ttlValido(ttlSegundos) {
  if (!Number.isInteger(ttlSegundos) || /** @type {number} */ (ttlSegundos) <= 0) {
    throw erroDeValidacao('ttlSegundos', 'Validade da URL inválida: use segundos inteiros.');
  }

  return Math.min(/** @type {number} */ (ttlSegundos), TTL_URL.MAXIMO_SEGUNDOS);
}

const erroArquivoNaoEncontrado = () => erroNaoEncontrado('Arquivo não encontrado.');

/**
 * URL assinada de leitura, de vida curta. Ordem: o arquivo tem de existir no
 * tenant (RLS; outro tenant ou inexistente dá 404), o módulo dono tem de
 * autorizar o ator (sem gancho ou negado dá 403) e o arquivo tem de estar
 * disponível e dentro da retenção (senão 404: retenção vencida já não abre,
 * mesmo antes de o job do B8 apagar). O `Content-Type` da resposta é o MIME
 * gravado.
 *
 * @param {{ tenantId: string, arquivoId: string, ator: Ator, ttlSegundos?: number }} pedido
 * @returns {Promise<{ url: string, expiraEm: string }>}
 */
export async function urlAssinada({
  tenantId,
  arquivoId,
  ator,
  ttlSegundos = TTL_URL.PADRAO_SEGUNDOS,
}) {
  const ttl = ttlValido(ttlSegundos);

  if (!ehUuid(tenantId) || !ehUuid(arquivoId) || ator?.tenantId !== tenantId) {
    throw erroArquivoNaoEncontrado();
  }

  const arquivo = await buscarArquivo(tenantId, arquivoId);

  if (!arquivo) {
    throw erroArquivoNaoEncontrado();
  }

  if (!(await moduloAutoriza(ator, arquivo))) {
    throw new AppError({
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: ERROR_CODES.FORBIDDEN,
      message: 'Sem permissão para ver este arquivo.',
    });
  }

  if (arquivo.estado !== ESTADOS_DO_ARQUIVO.DISPONIVEL) {
    throw erroArquivoNaoEncontrado();
  }

  const { provedor, agora } = estado();
  const instante = agora();

  if (arquivo.retencaoAte && arquivo.retencaoAte.getTime() <= instante) {
    throw erroArquivoNaoEncontrado();
  }

  if (!provedor) {
    throw erroProvedorIndisponivel();
  }

  try {
    const url = await provedor.urlDeLeitura({
      chave: arquivo.chave,
      ttlSegundos: ttl,
      mime: arquivo.mime,
      disposicao: cabecalhoDeDisposicao(arquivo.id, arquivo.mime),
    });
    const expiraEm = new Date(instante + ttl * TIME_UNITS.MILLISECONDS_PER_SECOND);

    return { url, expiraEm: expiraEm.toISOString() };
  } catch (erro) {
    console.error(`[armazenamento] URL do arquivo ${arquivo.id} falhou: ${codigoDoErro(erro)}`);

    throw erroProvedorIndisponivel(erro);
  }
}

/** @param {unknown} [cause] */
function erroProvedorIndisponivel(cause) {
  return new AppError({
    statusCode: HTTP_STATUS.SERVICE_UNAVAILABLE,
    code: ERROR_CODES.EXTERNAL_SERVICE_UNAVAILABLE,
    message: 'O armazenamento de arquivos está indisponível no momento.',
    cause,
  });
}

/**
 * O gancho do módulo dono libera? Só `true` libera; gancho ausente, outro
 * valor ou erro negam.
 *
 * @param {Ator} ator
 * @param {import('./armazenamento.repository.js').ArquivoSalvo} arquivo
 */
async function moduloAutoriza(ator, arquivo) {
  const autorizar = autorizadorDeArquivo(arquivo.modulo);

  if (!autorizar) {
    return false;
  }

  try {
    const liberado = await autorizar(ator, {
      arquivoId: arquivo.id,
      tenantId: arquivo.tenantId,
      modulo: arquivo.modulo,
    });

    return liberado === true;
  } catch (erro) {
    console.error(
      `[armazenamento] autorização do arquivo ${arquivo.id} pelo módulo ${arquivo.modulo} falhou: ${codigoDoErro(erro)}`,
    );

    return false;
  }
}

/**
 * @param {ProvedorDeArquivos} provedor
 * @param {string} chave
 * @param {string} arquivoId
 * @returns {Promise<boolean>} `true` se apagou
 */
async function apagarNoProvedor(provedor, chave, arquivoId) {
  try {
    await provedor.apagar({ chave });

    return true;
  } catch (erro) {
    console.error(`[armazenamento] apagar o arquivo ${arquivoId} falhou: ${codigoDoErro(erro)}`);

    return false;
  }
}

/**
 * Exclui um arquivo: apaga no provedor, marca `excluido` com a data e desconta
 * o uso. Idempotente: já excluído ou inexistente não muda nada nem lança. Se
 * o provedor falha (ou não está configurado), a linha fica `excluido` com
 * `exclusao_pendente`, e `reprocessarExclusoesPendentes` tenta de novo.
 *
 * @param {{ tenantId: string, arquivoId: string }} alvo
 * @returns {Promise<{ arquivoId: string, estado: string | null, exclusaoPendente: boolean }>}
 *   `estado: null`: o arquivo não existe no tenant
 */
export async function excluirArquivo({ tenantId, arquivoId }) {
  if (!ehUuid(tenantId)) {
    throw erroDeValidacao('tenantId', 'Tenant inválido.');
  }

  if (!ehUuid(arquivoId)) {
    throw erroDeValidacao('arquivoId', 'Arquivo inválido.');
  }

  const arquivo = await buscarArquivo(tenantId, arquivoId);

  if (!arquivo) {
    return { arquivoId, estado: null, exclusaoPendente: false };
  }

  if (arquivo.estado === ESTADOS_DO_ARQUIVO.EXCLUIDO) {
    return { arquivoId, estado: arquivo.estado, exclusaoPendente: arquivo.exclusaoPendente };
  }

  let pendente = false;

  if (arquivo.estado === ESTADOS_DO_ARQUIVO.DISPONIVEL) {
    const { provedor } = estado();

    pendente = !provedor || !(await apagarNoProvedor(provedor, arquivo.chave, arquivo.id));
  }

  await marcarExcluido(tenantId, arquivoId, { pendente });

  return { arquivoId, estado: ESTADOS_DO_ARQUIVO.EXCLUIDO, exclusaoPendente: pendente };
}

/**
 * Exclusão em lote, para o C4 (anonimização) e a retenção do B8. Cada id
 * segue `excluirArquivo`; id que não existe no tenant só é contado.
 *
 * @param {{ tenantId: string, ids: string[] }} lote
 * @returns {Promise<{ excluidos: number, pendentes: number, naoEncontrados: number }>}
 */
export async function excluirPorIds({ tenantId, ids }) {
  if (!Array.isArray(ids)) {
    throw erroDeValidacao('ids', 'Lista de arquivos inválida.');
  }

  const relatorio = { excluidos: 0, pendentes: 0, naoEncontrados: 0 };

  for (const arquivoId of new Set(ids)) {
    const resultado = await excluirArquivo({ tenantId, arquivoId });

    if (resultado.estado === null) {
      relatorio.naoEncontrados += 1;
    } else {
      relatorio.excluidos += 1;
    }

    if (resultado.exclusaoPendente) {
      relatorio.pendentes += 1;
    }
  }

  return relatorio;
}

/**
 * Exclui todos os arquivos do tenant ainda não excluídos, opcionalmente só os
 * de um módulo. Só o lote: quem decide quando (C4, B8) chama.
 *
 * @param {{ tenantId: string, modulo?: string }} alvo
 * @returns {Promise<{ excluidos: number, pendentes: number, naoEncontrados: number }>}
 */
export async function excluirArquivosDoTenant({ tenantId, modulo }) {
  if (!ehUuid(tenantId)) {
    throw erroDeValidacao('tenantId', 'Tenant inválido.');
  }

  const total = { excluidos: 0, pendentes: 0, naoEncontrados: 0 };
  /** @type {string | null} */
  let depoisDe = null;

  for (;;) {
    const ids = await listarIdsAtivos({ tenantId, modulo, depoisDe, limite: LOTE_DE_EXCLUSAO });

    if (ids.length === 0) {
      break;
    }

    const parcial = await excluirPorIds({ tenantId, ids });

    total.excluidos += parcial.excluidos;
    total.pendentes += parcial.pendentes;
    total.naoEncontrados += parcial.naoEncontrados;
    depoisDe = ids[ids.length - 1];
  }

  return total;
}

/**
 * Apaga do provedor todo objeto do tenant, antes de a empresa ser excluída
 * (B8, `deleteTenant`): exclui os arquivos ainda não excluídos (todos os
 * módulos) e tenta de novo as exclusões pendentes do tenant. Devolve quantos
 * objetos ainda podem estar no provedor; com algum, quem chama NÃO exclui a
 * empresa (a linha que guarda a chave do objeto sairia em cascata e o objeto
 * ficaria órfão).
 *
 * Sem provedor configurado: não mexe em nada; se o tenant tem objeto no
 * provedor (disponível ou exclusão pendente), eles contam como restantes.
 *
 * @param {{ tenantId: string }} alvo
 * @returns {Promise<{ excluidos: number, restantes: number }>}
 */
export async function apagarObjetosDoTenant({ tenantId }) {
  if (!ehUuid(tenantId)) {
    throw erroDeValidacao('tenantId', 'Tenant inválido.');
  }

  const { provedor } = estado();

  if (!provedor) {
    return { excluidos: 0, restantes: await contarObjetosNoProvedor(tenantId) };
  }

  const { excluidos } = await excluirArquivosDoTenant({ tenantId });

  for (;;) {
    const pendentes = await listarExclusoesPendentesDoTenant(tenantId, EXCLUSAO_PENDENTE.LOTE);
    let concluidos = 0;

    for (const { id, chave } of pendentes) {
      if (await apagarNoProvedor(provedor, chave, id)) {
        await concluirExclusao(tenantId, id);
        concluidos += 1;
      }
    }

    // Lote sem nenhum sucesso: o provedor está recusando, não adianta insistir.
    if (pendentes.length < EXCLUSAO_PENDENTE.LOTE || concluidos === 0) {
      break;
    }
  }

  return { excluidos, restantes: await contarObjetosNoProvedor(tenantId) };
}

/**
 * Tenta de novo apagar no provedor o que ficou com `exclusao_pendente`, de
 * todos os tenants. Roda no worker do atendimento. Sem provedor, não faz nada.
 *
 * @param {{ limite?: number }} [opcoes]
 * @returns {Promise<{ tentados: number, concluidos: number }>}
 */
export async function reprocessarExclusoesPendentes({ limite = EXCLUSAO_PENDENTE.LOTE } = {}) {
  const { provedor } = estado();

  if (!provedor) {
    return { tentados: 0, concluidos: 0 };
  }

  const pendentes = await listarExclusoesPendentes(limite);
  let concluidos = 0;

  for (const { id, tenantId, chave } of pendentes) {
    if (await apagarNoProvedor(provedor, chave, id)) {
      await concluirExclusao(tenantId, id);
      concluidos += 1;
    }
  }

  return { tentados: pendentes.length, concluidos };
}

/**
 * Percentual de uso **cortado** (nunca arredondado para cima) em
 * `CASAS_DO_PERCENTUAL` casas, em conta inteira para não sofrer com ponto
 * flutuante. É o único percentual: a tela, o nível do alerta e o e-mail usam
 * este valor, então "chegou a 80%" ou "a 100%" vale igual nos três, e 100%
 * coincide com o momento em que arquivo novo fica indisponível.
 *
 * @param {number} usado
 * @param {number} cota
 */
function percentualDe(usado, cota) {
  const fator = BASE_DECIMAL ** ALERTA_DE_COTA.CASAS_DO_PERCENTUAL;

  return Math.floor((usado * CEM_POR_CENTO * fator) / cota) / fator;
}

/** Percentual no formato do e-mail (pt-BR, até as casas do percentual). @param {number} valor */
const percentualEmTexto = (valor) =>
  new Intl.NumberFormat('pt-BR', {
    maximumFractionDigits: ALERTA_DE_COTA.CASAS_DO_PERCENTUAL,
  }).format(valor);

/**
 * Resumo do MASTER (`GET /admin/armazenamento`): uso total, cota, percentual e
 * a lista por tenant, do maior para o menor.
 */
export async function resumoDoArmazenamento() {
  const { cotaBytes } = estado();
  const [usadoBytes, porTenant] = await Promise.all([totalUsado(), usoPorTenant()]);

  return {
    usadoBytes,
    cotaBytes,
    percentual: percentualDe(usadoBytes, cotaBytes),
    porTenant,
  };
}

/** @param {number} bytes */
const emGb = (bytes) =>
  new Intl.NumberFormat('pt-BR', { maximumFractionDigits: ALERTA_DE_COTA.CASAS_DO_GB }).format(
    bytes / BYTES_POR_GB,
  );

/**
 * Alerta de cota aos MASTER ativos. Nível 100 com o total no teto ou acima,
 * 80 a partir de 80%; cada nível manda no máximo um e-mail por dia (controle
 * no banco, entre instâncias). Sem SMTP, só log.
 *
 * @param {{ usado: number, agora?: Date }} medicao
 * @returns {Promise<{ nivel: number | null, enviados: number }>}
 */
export async function verificarAlertaDeCota({ usado, agora }) {
  const { cotaBytes, config } = estado();
  const percentual = percentualDe(usado, cotaBytes);
  const { AVISO, ESGOTADA } = ALERTA_DE_COTA.NIVEIS;
  const nivel = percentual >= ESGOTADA ? ESGOTADA : percentual >= AVISO ? AVISO : null;

  if (nivel === null) {
    return { nivel: null, enviados: 0 };
  }

  if (!(await reservarAlerta(nivel, agora))) {
    return { nivel, enviados: 0 };
  }

  const percentualDoTexto = percentualEmTexto(percentual);

  if (!smtpConfigurado(config)) {
    console.warn(
      `[armazenamento] cota em ${percentualDoTexto}% (nível ${nivel}%); sem SMTP, o alerta fica só no log`,
    );

    return { nivel, enviados: 0 };
  }

  const assunto = ALERTA_DE_COTA.assunto(nivel);
  const texto = ALERTA_DE_COTA.corpo({
    percentual: percentualDoTexto,
    usadoGb: emGb(usado),
    cotaGb: emGb(cotaBytes),
  });
  const destinatarios = await emailsDosMasterAtivos();
  let enviados = 0;

  for (const destinatario of destinatarios) {
    try {
      await sendPlatformEmail(/** @type {Parameters<typeof sendPlatformEmail>[0]} */ (config), {
        to: destinatario,
        subject: assunto,
        text: texto,
      });

      enviados += 1;
    } catch (erro) {
      console.error(`[armazenamento] e-mail de alerta de cota falhou: ${codigoDoErro(erro)}`);
    }
  }

  console.info(
    `[armazenamento] alerta de cota de ${nivel}% enviado a ${enviados} de ${destinatarios.length} MASTER`,
  );

  return { nivel, enviados };
}

/** O alerta nunca derruba quem guarda. @param {number} usado */
async function alertarSemLancar(usado) {
  try {
    await verificarAlertaDeCota({ usado });
  } catch (erro) {
    console.error(`[armazenamento] verificação do alerta de cota falhou: ${codigoDoErro(erro)}`);
  }
}
