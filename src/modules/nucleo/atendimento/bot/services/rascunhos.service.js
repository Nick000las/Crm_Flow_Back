/**
 * @file Rascunho do modo sombra (S1-D01, SOM-01, SOM-02): a resposta do bot em `shadow` vira
 * rascunho pendente; uma pessoa da equipe aprova, edita (e envia) ou assume. Aprovar envia pelo
 * envio normal (janela de 24 h, fila do C9) uma vez só; mensagem nova do cliente torna o rascunho
 * obsoleto. Avisa o inbox (C12 `rascunho`) a cada mudança.
 * @layer service
 */
import { AppError, erroNaoEncontrado } from '#core/errors/app-error.js';
import { TIPOS_DE_ENVIO } from '#modules/nucleo/atendimento/constants.js';
import { motivoDoErro } from '#modules/nucleo/atendimento/envio/motivo-do-erro.js';
import { enviarMensagem } from '#modules/nucleo/atendimento/envio/services/envio.service.js';
import { atribuirConversa } from '#modules/nucleo/atendimento/inbox/services/atribuicao.service.js';
import { TIPOS_DE_AVISO } from '#modules/nucleo/atendimento/inbox/tempo-real.publico.js';
import { podeVerConversa } from '#modules/nucleo/atendimento/inbox/visibilidade.js';
import {
  lerInterativaGravada,
  paraMensagemDeSaida,
} from '#modules/nucleo/atendimento/rotinas/interativas.js';
import { avisarSemFalhar } from '#modules/nucleo/atendimento/services/avisar-conversa.service.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  assumirRascunho,
  concluirEnvioDoRascunho,
  criarRascunho,
  devolverParaPendente,
  lerDonoDaConversa,
  lerRascunho,
  lerRascunhoPendente,
  marcarObsoleto,
  obsoletarSuperados,
  tomarParaEnvio,
} from '../adapters/rascunhos.repository.js';
import {
  CONFLITOS_DO_RASCUNHO,
  ESTADOS_DO_RASCUNHO,
  ESTADOS_EM_ABERTO,
  PAPEIS_QUE_DECIDEM_RASCUNHO,
  RASCUNHO_FORA_DA_FILA,
} from '../rascunhos.constants.js';

/**
 * Regras:
 *
 * - Ler: quem vê a conversa (`podeVerConversa`, EQP-06; MASTER incluso). Agir: DONO e OPERADOR
 *   (MASTER só lê: 403). Conversa que o leitor não vê: 404, como inexistente.
 * - Aprovar e editar: tomam a posse (`pendente` → `enviando`) numa troca condicional; das
 *   chamadas simultâneas só uma envia, as outras recebem 409 `rascunho_ja_decidido`.
 * - O envio é o normal (`enviarMensagem`): confere a janela de 24 h, grava `pendente` e põe na
 *   fila. A mensagem sai com `tipo_envio = 'ia'` sem usuário (a voz é do bot; quem aprovou fica no
 *   rascunho), então o bot continua na conversa. Recusa antes de gravar (422 `JANELA_FECHADA`,
 *   400) devolve o rascunho a `pendente` e repassa o erro; falha inesperada deixa `enviando`
 *   (nunca reenvia às cegas).
 * - Fila de envio fora (R-25): a mensagem gravada fica `falhou` (nada saiu, nem sairá: o job que
 *   entrar depois encontra `falhou`). O rascunho volta a `pendente` (ou `vencido`), o inbox é
 *   avisado e a resposta é 503 `QUEUE_UNAVAILABLE` com `details.codigo = 'fila_indisponivel'`.
 *   Aprovar de novo grava outra mensagem; a posse do rascunho garante um envio só.
 * - O primeiro a aprovar ou assumir uma conversa sem dono passa a ser o responsável (D-C12-6).
 * - Assumir descarta o rascunho (nada sai); a pessoa responde pelo envio manual.
 *
 * @typedef {{ tenantId: string, userId: string, role: string }} Leitor
 * @typedef {import('../adapters/rascunhos.repository.js').LinhaDoRascunho} LinhaDoRascunho
 */

const PREFIXO_DO_LOG = '[atendimento]';
const CONVERSA_NAO_ENCONTRADA = 'Conversa não encontrada';
const RASCUNHO_NAO_ENCONTRADO = 'Rascunho não encontrado';
const MENSAGEM_DA_FILA_FORA =
  'O envio não saiu: a fila de mensagens está fora. O rascunho continua pendente, tente de novo';

const MENSAGENS_DO_CONFLITO = Object.freeze({
  [CONFLITOS_DO_RASCUNHO.JA_DECIDIDO]:
    'Este rascunho já foi decidido por alguém. Atualize a conversa',
  [CONFLITOS_DO_RASCUNHO.OBSOLETO]:
    'O cliente escreveu de novo (ou alguém já respondeu). O rascunho ficou desatualizado',
  [CONFLITOS_DO_RASCUNHO.SEM_TEXTO]:
    'O texto deste rascunho não existe mais. Edite antes de enviar',
});

/**
 * @param {string} codigo  `CONFLITOS_DO_RASCUNHO`
 * @param {string} [estado]
 */
const erroDoRascunho = (codigo, estado) =>
  new AppError({
    statusCode: HTTP_STATUS.CONFLICT,
    code: ERROR_CODES.RESOURCE_CONFLICT,
    message: MENSAGENS_DO_CONFLITO[codigo],
    details: { codigo, ...(estado ? { estado } : {}) },
  });

/** @param {Date | string | null | undefined} data */
const iso = (data) => (data ? new Date(data).toISOString() : null);

/**
 * As opções da mensagem com botões ou lista do rascunho (só o que a tela mostra), ou `null`.
 *
 * @param {unknown} valor
 */
function opcoesDoRascunho(valor) {
  const interativa = lerInterativaGravada(valor);

  return interativa
    ? {
        tipo: interativa.tipo,
        rotuloDoBotao: interativa.rotuloDoBotao,
        opcoes: interativa.opcoes.map(({ titulo, descricao }) => ({ titulo, descricao })),
      }
    : null;
}

/**
 * O rascunho no formato da resposta. `texto` é o que o bot redigiu; `textoEditado`, o que a
 * pessoa enviou no lugar.
 *
 * @param {LinhaDoRascunho} linha
 */
export function rascunhoDaResposta(linha) {
  const interativa = opcoesDoRascunho(linha.interativa);

  return {
    id: linha.id,
    conversaId: linha.conversaId,
    rodadaId: linha.rodadaId,
    estado: linha.estado,
    texto: linha.texto ?? null,
    textoEditado: linha.textoEditado ?? null,
    motivo: linha.motivo ?? null,
    criadoEm: iso(linha.criadoEm),
    decididoEm: iso(linha.decididoEm),
    decididoPor: linha.decididoPorId
      ? { id: linha.decididoPorId, nome: linha.decididoPorNome ?? null }
      : null,
    mensagemId: linha.mensagemId ?? null,
    // Botões ou lista que saem com o texto (S2-A12): o humano vê as opções ao aprovar.
    ...(interativa ? { interativa } : {}),
  };
}

/** @param {Leitor} leitor */
function exigirQuemDecide(leitor) {
  if (!PAPEIS_QUE_DECIDEM_RASCUNHO.includes(leitor.role)) {
    throw new AppError({
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: ERROR_CODES.FORBIDDEN,
      message: 'Seu perfil só pode ler o rascunho do bot',
    });
  }
}

/**
 * A conversa existe e o leitor a vê; senão 404.
 *
 * @param {Leitor} leitor
 * @param {string} conversaId
 */
async function conversaVisivel(leitor, conversaId) {
  const conversa = await lerDonoDaConversa(leitor.tenantId, conversaId);

  if (!conversa || !podeVerConversa({ usuarioId: leitor.userId, papel: leitor.role }, conversa)) {
    throw erroNaoEncontrado(CONVERSA_NAO_ENCONTRADA);
  }

  return conversa;
}

/**
 * O rascunho superado vira obsoleto e o inbox é avisado.
 *
 * @param {string} tenantId
 * @param {LinhaDoRascunho} linha
 */
async function tornarObsoleto(tenantId, linha) {
  const mudou = await marcarObsoleto(tenantId, {
    rascunhoId: linha.id,
    motivo: /** @type {string} */ (linha.motivoSuperado),
  });

  if (mudou) {
    await avisarSemFalhar(tenantId, linha.conversaId, TIPOS_DE_AVISO.RASCUNHO, {
      rascunhoId: linha.id,
    });
  }
}

/**
 * Modo `shadow`: cria o rascunho pendente da rodada e avisa o inbox. Chamado pelo orquestrador
 * (`guardarRascunho`). Nunca lança.
 *
 * @param {{ tenantId: string, conversaId: string, rodadaId: string }} pedido
 * @returns {Promise<string | null>} o id do rascunho criado
 */
export async function guardarRascunhoDaRodada({ tenantId, conversaId, rodadaId }) {
  try {
    const criado = await criarRascunho(tenantId, { conversaId, rodadaId });

    if (!criado) {
      return null;
    }

    console.info(
      `${PREFIXO_DO_LOG} bot redigiu (modo sombra): rascunho ${criado.id} ${criado.estado}, rodada ${rodadaId}, conversa ${conversaId} (tenant ${tenantId})`,
    );

    await avisarSemFalhar(tenantId, conversaId, TIPOS_DE_AVISO.RASCUNHO, { rascunhoId: criado.id });

    return criado.id;
  } catch {
    console.error(
      `${PREFIXO_DO_LOG} rascunho não gravado: rodada ${rodadaId}, conversa ${conversaId} (tenant ${tenantId})`,
    );

    return null;
  }
}

/**
 * Mensagem nova do cliente (ou resposta manual): os pendentes superados da conversa ficam
 * obsoletos e o inbox é avisado. Chamado pelo orquestrador a cada mensagem recebida. Nunca lança
 * (a aprovação confere de novo).
 *
 * @param {string} tenantId
 * @param {string} conversaId
 * @returns {Promise<void>}
 */
export async function obsoletarRascunhosSuperados(tenantId, conversaId) {
  try {
    const ids = await obsoletarSuperados(tenantId, conversaId);

    if (ids.length > 0) {
      await avisarSemFalhar(tenantId, conversaId, TIPOS_DE_AVISO.RASCUNHO, { rascunhoId: ids[0] });
    }
  } catch {
    console.warn(
      `${PREFIXO_DO_LOG} rascunhos não conferidos: conversa ${conversaId} (tenant ${tenantId})`,
    );
  }
}

/**
 * GET: o rascunho pendente da conversa, ou `null`. O superado vira obsoleto na leitura.
 *
 * @param {Leitor} leitor
 * @param {string} conversaId
 */
export async function obterRascunhoPendente(leitor, conversaId) {
  await conversaVisivel(leitor, conversaId);

  const linha = await lerRascunhoPendente(leitor.tenantId, conversaId);

  if (!linha) {
    return { rascunho: null };
  }

  if (linha.motivoSuperado) {
    await tornarObsoleto(leitor.tenantId, linha);

    return { rascunho: null };
  }

  return { rascunho: rascunhoDaResposta(linha) };
}

/**
 * Por que a posse não veio: 404 se o rascunho não é da conversa; 409 com o código.
 *
 * @param {Leitor} leitor
 * @param {string} conversaId
 * @param {string} rascunhoId
 * @returns {Promise<never>}
 */
async function recusarDecisao(leitor, conversaId, rascunhoId) {
  const linha = await lerRascunho(leitor.tenantId, { conversaId, rascunhoId });

  if (!linha) {
    throw erroNaoEncontrado(RASCUNHO_NAO_ENCONTRADO);
  }

  const emAberto = ESTADOS_EM_ABERTO.includes(linha.estado);

  if (emAberto && linha.motivoSuperado) {
    await tornarObsoleto(leitor.tenantId, linha);

    throw erroDoRascunho(CONFLITOS_DO_RASCUNHO.OBSOLETO, ESTADOS_DO_RASCUNHO.OBSOLETO);
  }

  if (emAberto) {
    throw erroDoRascunho(CONFLITOS_DO_RASCUNHO.SEM_TEXTO, linha.estado);
  }

  if (linha.estado === ESTADOS_DO_RASCUNHO.OBSOLETO) {
    throw erroDoRascunho(CONFLITOS_DO_RASCUNHO.OBSOLETO, linha.estado);
  }

  throw erroDoRascunho(CONFLITOS_DO_RASCUNHO.JA_DECIDIDO, linha.estado);
}

/**
 * Conversa sem dono: quem decidiu passa a ser o responsável (D-C12-6), pela atribuição do inbox
 * (histórico e aviso `atribuicao`). Perdeu a corrida para outra pessoa: segue sem lançar.
 *
 * @param {Leitor} leitor
 * @param {string} conversaId
 * @param {{ responsavelId: string | null }} conversa
 * @returns {Promise<{ responsavelId: string | null, aviso?: object }>} o responsável depois e, se
 *   assumir passou do limite de conversas da pessoa (EQP-04), o aviso
 */
async function assumirSeSemDono(leitor, conversaId, conversa) {
  if (conversa.responsavelId) {
    return { responsavelId: conversa.responsavelId };
  }

  try {
    const { responsavelId, aviso } = await atribuirConversa(leitor, conversaId, {});

    return { responsavelId, ...(aviso ? { aviso } : {}) };
  } catch (erro) {
    if (!(erro instanceof AppError)) {
      throw erro;
    }

    const atual = await lerDonoDaConversa(leitor.tenantId, conversaId);

    return { responsavelId: atual?.responsavelId ?? null };
  }
}

/**
 * Envia o texto do rascunho já tomado. Recusa antes de gravar devolve a `pendente`.
 *
 * @param {Leitor} leitor
 * @param {{ conversaId: string, rascunhoId: string, texto: string,
 *   interativa?: unknown }} pedido
 */
async function enviarTextoDoRascunho(leitor, { conversaId, rascunhoId, texto, interativa }) {
  const gravada = lerInterativaGravada(interativa);

  try {
    return await enviarMensagem({
      tenantId: leitor.tenantId,
      conversaId,
      // Com botões ou lista (S2-A12) o texto, aprovado ou editado, vira o corpo da mensagem.
      mensagem: gravada
        ? /** @type {any} */ (paraMensagemDeSaida(gravada, { corpo: texto }))
        : { tipo: 'texto', texto },
      tipoEnvio: TIPOS_DE_ENVIO.IA,
      usuarioId: null,
      leitor: { usuarioId: leitor.userId, papel: leitor.role },
    });
  } catch (erro) {
    if (erro instanceof AppError && erro.statusCode < HTTP_STATUS.INTERNAL_SERVER_ERROR) {
      await devolverParaPendente(leitor.tenantId, rascunhoId);
    } else {
      console.error(
        `${PREFIXO_DO_LOG} rascunho ${rascunhoId} preso em envio (tenant ${leitor.tenantId}): falha inesperada`,
      );
    }

    throw erro;
  }
}

/**
 * A fila recusou o job (R-25): nada saiu. O rascunho volta a ficar em aberto, o inbox é avisado
 * e a pessoa recebe o 503 para tentar de novo.
 *
 * @param {Leitor} leitor
 * @param {{ conversaId: string, rascunhoId: string, mensagemId: string }} pedido
 * @returns {Promise<never>}
 */
async function recusarPorFilaFora(leitor, { conversaId, rascunhoId, mensagemId }) {
  console.error(
    `${PREFIXO_DO_LOG} rascunho ${rascunhoId} volta a pendente: mensagem ${mensagemId} fora da fila (tenant ${leitor.tenantId})`,
  );

  await devolverParaPendente(leitor.tenantId, rascunhoId);
  await avisarSemFalhar(leitor.tenantId, conversaId, TIPOS_DE_AVISO.RASCUNHO, { rascunhoId });

  const linha = await lerRascunho(leitor.tenantId, { conversaId, rascunhoId });

  throw new AppError({
    statusCode: HTTP_STATUS.SERVICE_UNAVAILABLE,
    code: ERROR_CODES.QUEUE_UNAVAILABLE,
    message: MENSAGEM_DA_FILA_FORA,
    details: {
      codigo: RASCUNHO_FORA_DA_FILA,
      estado: linha?.estado ?? null,
      mensagemId,
    },
  });
}

/**
 * Aprovar (sem `textoEditado`) ou editar e enviar.
 *
 * @param {Leitor} leitor
 * @param {{ conversaId: string, rascunhoId: string, textoEditado: string | null }} pedido
 */
async function decidirEnvio(leitor, { conversaId, rascunhoId, textoEditado }) {
  exigirQuemDecide(leitor);

  const conversa = await conversaVisivel(leitor, conversaId);
  const posse = await tomarParaEnvio(leitor.tenantId, {
    conversaId,
    rascunhoId,
    usuarioId: leitor.userId,
    textoEditado,
  });

  if (!posse) {
    return recusarDecisao(leitor, conversaId, rascunhoId);
  }

  const envio = await enviarTextoDoRascunho(leitor, {
    conversaId,
    rascunhoId,
    texto: posse.texto,
    interativa: posse.interativa,
  });

  if (envio.foraDaFila) {
    return recusarPorFilaFora(leitor, { conversaId, rascunhoId, mensagemId: envio.mensagemId });
  }

  await concluirEnvioDoRascunho(leitor.tenantId, {
    rascunhoId,
    estado: textoEditado ? ESTADOS_DO_RASCUNHO.EDITADO : ESTADOS_DO_RASCUNHO.APROVADO,
    mensagemId: envio.mensagemId,
  });

  const posseDaConversa = await assumirSeSemDono(leitor, conversaId, conversa);

  await avisarSemFalhar(leitor.tenantId, conversaId, TIPOS_DE_AVISO.RASCUNHO, { rascunhoId });

  const linha = await lerRascunho(leitor.tenantId, { conversaId, rascunhoId });

  return {
    rascunho: linha ? rascunhoDaResposta(linha) : null,
    envio: {
      mensagemId: envio.mensagemId,
      envioEstado: envio.envioEstado,
      statusEntrega: envio.statusEntrega,
      erroCodigo: envio.erroCodigo,
      erroMotivo: motivoDoErro(envio.erroCodigo),
    },
    ...posseDaConversa,
  };
}

/**
 * POST .../aprovar: envia o texto que o bot redigiu.
 *
 * @param {Leitor} leitor
 * @param {string} conversaId
 * @param {string} rascunhoId
 */
export function aprovarRascunho(leitor, conversaId, rascunhoId) {
  return decidirEnvio(leitor, { conversaId, rascunhoId, textoEditado: null });
}

/**
 * POST .../editar: envia o texto editado no lugar do redigido. Texto igual ao do bot conta
 * como aprovação sem edição.
 *
 * @param {Leitor} leitor
 * @param {string} conversaId
 * @param {string} rascunhoId
 * @param {{ texto: string }} entrada
 */
export async function editarRascunho(leitor, conversaId, rascunhoId, { texto }) {
  exigirQuemDecide(leitor);
  await conversaVisivel(leitor, conversaId);

  const atual = await lerRascunho(leitor.tenantId, { conversaId, rascunhoId });

  if (!atual) {
    throw erroNaoEncontrado(RASCUNHO_NAO_ENCONTRADO);
  }

  const textoEditado = texto === atual.texto ? null : texto;

  return decidirEnvio(leitor, { conversaId, rascunhoId, textoEditado });
}

/**
 * POST .../assumir: a pessoa descarta o rascunho e responde ela mesma; nada é enviado. Sem dono,
 * a conversa passa a ser dela.
 *
 * @param {Leitor} leitor
 * @param {string} conversaId
 * @param {string} rascunhoId
 */
export async function assumirRascunhoDaConversa(leitor, conversaId, rascunhoId) {
  exigirQuemDecide(leitor);

  const conversa = await conversaVisivel(leitor, conversaId);
  const assumiu = await assumirRascunho(leitor.tenantId, {
    conversaId,
    rascunhoId,
    usuarioId: leitor.userId,
  });

  if (!assumiu) {
    const linha = await lerRascunho(leitor.tenantId, { conversaId, rascunhoId });

    if (!linha) {
      throw erroNaoEncontrado(RASCUNHO_NAO_ENCONTRADO);
    }

    throw erroDoRascunho(
      linha.estado === ESTADOS_DO_RASCUNHO.OBSOLETO
        ? CONFLITOS_DO_RASCUNHO.OBSOLETO
        : CONFLITOS_DO_RASCUNHO.JA_DECIDIDO,
      linha.estado,
    );
  }

  const posseDaConversa = await assumirSeSemDono(leitor, conversaId, conversa);

  await avisarSemFalhar(leitor.tenantId, conversaId, TIPOS_DE_AVISO.RASCUNHO, { rascunhoId });

  const linha = await lerRascunho(leitor.tenantId, { conversaId, rascunhoId });

  return { rascunho: linha ? rascunhoDaResposta(linha) : null, ...posseDaConversa };
}
