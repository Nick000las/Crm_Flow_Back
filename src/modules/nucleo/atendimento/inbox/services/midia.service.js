/**
 * @file Quem vê a mídia das conversas (S1-E05, EQP-06), pela mesma regra da conversa
 * (`visibilidade.js`): o arquivo do C5 vale o que vale a conversa em que foi usado. Atende o
 * gancho `autorizarArquivo`, a conferência do arquivo no envio e a leitura da mídia de uma
 * mensagem pelo inbox (URL assinada curta do C5).
 * @layer service
 */
import { urlAssinada } from '#core/armazenamento/armazenamento.js';
import { ESTADOS_DO_ARQUIVO } from '#core/armazenamento/constants.js';
import { AppError, erroNaoEncontrado } from '#core/errors/app-error.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { buscarMidiaDaMensagem, listarConversasDoArquivo } from '../adapters/midia.repository.js';
import { buscarResponsavelDaConversa } from '../adapters/tempo-real.repository.js';
import { ehGestao, podeVerConversa } from '../visibilidade.js';

/**
 * @typedef {import('../visibilidade.js').Leitor} LeitorDaVisibilidade
 * @typedef {{ tenantId: string, userId: string, role: string }} LeitorDoInbox
 */

/** Origem do ator humano no C2 (`ORIGENS_ATOR.USUARIO`), a que o gancho do C5 aceita. */
const ORIGEM_HUMANA = 'usuario';

const MENSAGEM_CONVERSA_NAO_ENCONTRADA = 'Conversa não encontrada';
const MENSAGEM_MIDIA_NAO_ENCONTRADA = 'Mídia não encontrada';

/**
 * O leitor pode ler o arquivo? Vê se vê alguma conversa com mensagem que usa o arquivo. Arquivo
 * que não está em mensagem nenhuma (upload ainda não enviado; o C5 não guarda a conversa de
 * origem): só a gestão, que vê tudo.
 *
 * @param {LeitorDaVisibilidade} leitor
 * @param {{ tenantId: string, arquivoId: string }} arquivo
 * @returns {Promise<boolean>}
 */
export async function podeVerArquivo(leitor, { tenantId, arquivoId }) {
  const conversas = await listarConversasDoArquivo(tenantId, arquivoId);

  if (conversas.length === 0) {
    return ehGestao(leitor.papel);
  }

  return conversas.some((conversa) => podeVerConversa(leitor, conversa));
}

/**
 * O leitor pode mandar este arquivo numa mensagem? Não, se ele já está em mensagem de conversa
 * que o leitor não vê: senão bastaria reenviar o id numa conversa própria para ler a mídia de
 * outra. Upload ainda não enviado passa (é o caso normal do envio de mídia).
 *
 * @param {LeitorDaVisibilidade} leitor
 * @param {{ tenantId: string, arquivoId: string }} arquivo
 * @returns {Promise<boolean>}
 */
export async function podeUsarArquivoNoEnvio(leitor, { tenantId, arquivoId }) {
  const conversas = await listarConversasDoArquivo(tenantId, arquivoId);

  return conversas.every((conversa) => podeVerConversa(leitor, conversa));
}

/** @param {LeitorDoInbox} leitor */
const leitorDaVisibilidade = (leitor) => ({ usuarioId: leitor.userId, papel: leitor.role });

function erroMidiaExpirada() {
  return new AppError({
    statusCode: HTTP_STATUS.GONE,
    code: ERROR_CODES.MIDIA_EXPIRADA,
    message: 'A mídia desta mensagem não está mais disponível.',
  });
}

/**
 * O arquivo já saiu: excluído (retenção, cascata) ou com a retenção do C5 vencida, mesmo antes
 * de o job apagar.
 *
 * @param {{ estado: string | null, retencaoAte: Date | null }} midia
 * @param {number} agora
 */
const midiaExpirou = (midia, agora) =>
  midia.estado === ESTADOS_DO_ARQUIVO.EXCLUIDO ||
  (midia.retencaoAte !== null && midia.retencaoAte.getTime() <= agora);

/**
 * A URL assinada pelo C5, que confere o gancho `autorizarArquivo` de novo. Negado lá vira 404,
 * como aqui: nunca se revela que o arquivo existe.
 *
 * @param {LeitorDoInbox} leitor
 * @param {string} arquivoId
 */
async function urlDaMidia(leitor, arquivoId) {
  try {
    return await urlAssinada({
      tenantId: leitor.tenantId,
      arquivoId,
      ator: {
        tenantId: leitor.tenantId,
        usuarioId: leitor.userId,
        papel: leitor.role,
        origem: ORIGEM_HUMANA,
      },
    });
  } catch (erro) {
    if (erro instanceof AppError && erro.statusCode === HTTP_STATUS.FORBIDDEN) {
      throw erroNaoEncontrado(MENSAGEM_MIDIA_NAO_ENCONTRADA);
    }

    throw erro;
  }
}

/**
 * GET /atendimento/conversas/:conversaId/mensagens/:mensagemId/midia: a URL assinada curta da
 * mídia, para a prévia e o player do inbox.
 *
 * - conversa inexistente, de outro tenant ou fora do alcance do leitor: 404;
 * - mensagem que não é da conversa ou sem mídia (ou mídia que nunca chegou): 404;
 * - arquivo excluído ou com a retenção vencida: 410 `MIDIA_EXPIRADA`.
 *
 * @param {LeitorDoInbox} leitor
 * @param {string} conversaId
 * @param {string} mensagemId
 * @returns {Promise<{ url: string, expiraEm: string, mime: string, nome: string | null, tamanho: number }>}
 */
export async function obterMidiaDaMensagem(leitor, conversaId, mensagemId) {
  const conversa = await buscarResponsavelDaConversa(leitor.tenantId, conversaId);

  if (!conversa || !podeVerConversa(leitorDaVisibilidade(leitor), conversa)) {
    throw erroNaoEncontrado(MENSAGEM_CONVERSA_NAO_ENCONTRADA);
  }

  const midia = await buscarMidiaDaMensagem(leitor.tenantId, { conversaId, mensagemId });

  if (!midia?.arquivoId || !midia.estado) {
    throw erroNaoEncontrado(MENSAGEM_MIDIA_NAO_ENCONTRADA);
  }

  if (midiaExpirou(midia, Date.now())) {
    throw erroMidiaExpirada();
  }

  if (midia.estado !== ESTADOS_DO_ARQUIVO.DISPONIVEL) {
    throw erroNaoEncontrado(MENSAGEM_MIDIA_NAO_ENCONTRADA);
  }

  const { url, expiraEm } = await urlDaMidia(leitor, midia.arquivoId);

  return {
    url,
    expiraEm,
    mime: /** @type {string} */ (midia.mime),
    nome: midia.nome ?? null,
    tamanho: /** @type {number} */ (midia.tamanho),
  };
}
