/**
 * @file Fila dos e-mails da plataforma (M6 da sprint de negócio): quem avisa
 * (página de status, trial, status da conta) só enfileira, com uma chave que
 * deduplica; um job envia, tenta de novo com espera e desiste depois do
 * máximo. Assim o aviso é idempotente com o job repetido ou com dois workers.
 */
import { getAdminClient } from '#core/db/tenantClient.js';

import { FILA_EMAIL } from './constants.js';
import {
  apagarEmailsAntigos,
  inserirEmails,
  marcarEnviado,
  marcarFalha,
  reservarPendentes,
} from './fila.repository.js';
import { sendPlatformEmail, smtpConfigurado } from './smtp.js';

/** @typedef {import('./fila.repository.js').EmailNaFila} EmailNaFila */

const MS_POR_DIA = 86_400_000;

/**
 * Corta o texto que passaria do tamanho da coluna (um nome de tenant longo
 * não pode derrubar a troca de status que enfileira o aviso).
 *
 * @param {EmailNaFila} email
 * @returns {EmailNaFila}
 */
const caberNasColunas = (email) => ({
  ...email,
  chave: email.chave.slice(0, FILA_EMAIL.CHAVE_MAX),
  para: email.para.slice(0, FILA_EMAIL.PARA_MAX),
  assunto: email.assunto.slice(0, FILA_EMAIL.ASSUNTO_MAX),
  botao: email.botao && { ...email.botao, rotulo: email.botao.rotulo.slice(0, FILA_EMAIL.ROTULO_MAX) },
});

/**
 * @param {EmailNaFila[]} emails
 * @param {{ tx?: import('@prisma/client').Prisma.TransactionClient, agora?: Date }} [opcoes]
 *   `tx`: entra na transação de quem enfileira (some junto se ela desfizer)
 * @returns {Promise<number>} quantos entraram (os repetidos não contam)
 */
export async function enfileirarEmails(emails, { tx, agora = new Date() } = {}) {
  if (emails.length === 0) {
    return 0;
  }

  // Em lotes (um INSERT só com milhares de inscritos passaria do limite de
  // parâmetros), mas todos ou nenhum: quem confere "já avisou?" pela fila não
  // pode ver metade do aviso.
  const inserirTodos = async (/** @type {import('@prisma/client').Prisma.TransactionClient} */ transacao) => {
    let inseridos = 0;

    for (let inicio = 0; inicio < emails.length; inicio += FILA_EMAIL.LINHAS_POR_INSERT) {
      inseridos += await inserirEmails(
        emails.slice(inicio, inicio + FILA_EMAIL.LINHAS_POR_INSERT).map(caberNasColunas),
        agora,
        transacao,
      );
    }

    return inseridos;
  };

  return tx
    ? inserirTodos(tx)
    : getAdminClient().$transaction(inserirTodos, { timeout: FILA_EMAIL.TRANSACAO_MS });
}

/** @param {unknown} erro */
function textoDoErro(erro) {
  const { message, cause } = /** @type {{ message?: string, cause?: { message?: string } }} */ (
    erro ?? {}
  );

  return [message, cause?.message].filter(Boolean).join(': ').slice(0, FILA_EMAIL.ERRO_MAX) || 'erro';
}

/**
 * Recusa definitiva do destinatário (5xx no `RCPT TO`: caixa inexistente):
 * não tenta de novo. Outro 5xx (credencial, remetente não autorizado) é
 * configuração do servidor e volta a tentar: corrigida, a fila sai.
 *
 * @param {unknown} erro
 */
function falhaPermanente(erro) {
  const causa = /** @type {{ cause?: { responseCode?: number, command?: string } }} */ (erro)?.cause;

  return (
    causa?.command === 'RCPT TO' &&
    typeof causa.responseCode === 'number' &&
    causa.responseCode >= FILA_EMAIL.CODIGO_FALHA_PERMANENTE
  );
}

/**
 * Registra o resultado de uma linha sem derrubar o lote: se o banco falhar
 * aqui, a linha volta para a fila quando a reserva vencer.
 *
 * @param {() => Promise<unknown>} registrar
 * @param {string} id
 */
async function registrarSemDerrubar(registrar, id) {
  try {
    await registrar();
  } catch (erro) {
    console.error(`[email] não gravou o resultado do e-mail ${id}:`, /** @type {Error} */ (erro).message);
  }
}

/**
 * Uma rodada: reserva um lote e envia um por um. Sem SMTP configurado, não
 * toca na fila (nada se perde). A garantia é "pelo menos uma vez": só um
 * processador que morre no meio do lote faz a linha sair de novo.
 *
 * @param {{
 *   config: Parameters<typeof sendPlatformEmail>[0], agora?: Date, lote?: number,
 *   prefixoDaChave?: string,
 * }} pedido  `prefixoDaChave`: só as chaves que começam assim (isola um tipo de aviso)
 * @returns {Promise<{ enviados: number, falhas: number }>}
 */
export async function processarFilaDeEmails({
  config,
  agora = new Date(),
  lote = FILA_EMAIL.LOTE,
  prefixoDaChave,
}) {
  const relatorio = { enviados: 0, falhas: 0 };

  if (!smtpConfigurado(config)) {
    return relatorio;
  }

  const piorCasoDoLote = lote * FILA_EMAIL.TIMEOUTS_POR_ENVIO * config.SMTP_TIMEOUT_MS;
  const reservados = await reservarPendentes({
    agora,
    reservaAte: new Date(agora.getTime() + Math.max(FILA_EMAIL.RESERVA_MS, piorCasoDoLote)),
    lote,
    prefixoDaChave,
  });

  for (const linha of reservados) {
    let erroDoEnvio = null;

    try {
      await sendPlatformEmail(config, {
        to: linha.para,
        subject: linha.assunto,
        text: linha.texto,
        botao: linha.botao_url
          ? { url: linha.botao_url, rotulo: /** @type {string} */ (linha.botao_rotulo) }
          : null,
        rodape: linha.rodape,
        descadastroUrl: linha.descadastro_url,
      });
    } catch (erro) {
      erroDoEnvio = erro;
    }

    if (!erroDoEnvio) {
      // Saiu: falhar ao gravar não conta como falha do envio.
      await registrarSemDerrubar(() => marcarEnviado(linha.id, agora), linha.id);
      relatorio.enviados += 1;
      continue;
    }

    const tentativa = linha.tentativas + 1;
    const tentarDeNovo = tentativa < FILA_EMAIL.MAX_TENTATIVAS && !falhaPermanente(erroDoEnvio);

    await registrarSemDerrubar(
      () =>
        marcarFalha(linha.id, {
          erro: textoDoErro(erroDoEnvio),
          proximaEm: tentarDeNovo
            ? new Date(agora.getTime() + FILA_EMAIL.ESPERAS_MS[tentativa - 1])
            : null,
        }),
      linha.id,
    );

    relatorio.falhas += 1;
  }

  return relatorio;
}

/**
 * @param {Date} [agora]
 * @returns {Promise<number>} quantos foram apagados
 */
export function purgarEmailsAntigos(agora = new Date()) {
  return apagarEmailsAntigos(new Date(agora.getTime() - FILA_EMAIL.RETENCAO_DIAS * MS_POR_DIA));
}
