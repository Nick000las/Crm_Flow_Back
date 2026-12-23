/**
 * @file Leitura do PDF de uma mensagem recebida (S3-F04, ENT-05).
 */
import { UnrecoverableError } from 'bullmq';

import { conteudoBate } from '#core/armazenamento/tipos.js';
import { pedirRespostaDoBot } from '#modules/nucleo/atendimento/bot/services/pedido.service.js';
import { lerArquivoDeSaida } from '#modules/nucleo/atendimento/canais/arquivo-de-saida.js';
import {
  buscarMensagemParaLer,
  contarLeituras,
  gravarLeitura,
  gravarNaoLida,
} from '#modules/nucleo/atendimento/imagens/adapters/imagens.repository.js';
import { ORIGENS_DA_LEITURA } from '#modules/nucleo/atendimento/imagens/constants.js';
import {
  codigoDoErro,
  ehDefinitivo,
} from '#modules/nucleo/atendimento/imagens/erros-da-leitura.js';
import { TIPOS_DE_AVISO } from '#modules/nucleo/atendimento/inbox/tempo-real.publico.js';
import { avisarSemFalhar } from '#modules/nucleo/atendimento/services/avisar-conversa.service.js';

import { LIMITES_DA_LEITURA_DE_DOCUMENTO as LIMITES, MOTIVOS_DO_DOCUMENTO } from '../constants.js';
import { extrairPdfIsolado } from '../extracao-isolada.js';
import { lerDocumento } from '../leitura.js';

/**
 * SERVICE: o job da fila `atendimento-leitura-de-documento`. Roda depois que o documento recebido foi
 * guardado (C5) e grava o texto dele em `leituras_de_imagem` (`origem = 'documento'`), para o inbox
 * mostrar a nota e para a rodada do bot ler como DADO, nunca como instrução.
 *
 * - Desligado por padrão: sem a chave do tenant (`config_bot.entender_documentos`), não faz nada e não
 *   grava (a rodada do bot não espera).
 * - Sem IA: o texto é extraído aqui mesmo, num processo com prazo e memória próprios. Nada sai para
 *   provedor nenhum nesta etapa.
 * - Só PDF, pela assinatura dos bytes. Senha, corrompido, só imagem, acima dos tetos ou dos limites
 *   por conversa e por dia: `nao_lida` com o motivo, e o bot segue sem o documento.
 * - Falha transitória (armazenamento fora) relança para o BullMQ; definitiva, ou na última tentativa,
 *   grava `nao_lida` (`falhou`).
 * - Tudo que é gravado já passou pelo mascaramento do C11. Log só com ids e códigos.
 */

const PREFIXO_DO_LOG = '[atendimento]';
const TIPO_DOCUMENTO = 'documento';
const DIRECAO_ENTRADA = 'entrada';
const ASSINATURA_DO_PDF = 'PDF';
const { DOCUMENTO: ORIGEM } = ORIGENS_DA_LEITURA;

/**
 * O limite já atingido, ou `null`.
 *
 * @param {string} tenantId
 * @param {string} conversaId
 */
async function limiteAtingido(tenantId, conversaId) {
  const feitas = await contarLeituras(tenantId, conversaId, ORIGEM);

  if (feitas.naConversaNaHora >= LIMITES.POR_CONVERSA_NA_HORA) {
    return MOTIVOS_DO_DOCUMENTO.LIMITE_DA_CONVERSA;
  }

  return feitas.noTenantNoDia >= LIMITES.POR_TENANT_NO_DIA
    ? MOTIVOS_DO_DOCUMENTO.LIMITE_DO_DIA
    : null;
}

/**
 * Baixa e lê: a leitura pronta, ou o motivo de não ler.
 *
 * @param {string} tenantId
 * @param {string} arquivoId
 * @returns {Promise<{ leitura: NonNullable<ReturnType<typeof lerDocumento>> } | { motivo: string }>}
 */
async function baixarELer(tenantId, arquivoId) {
  const arquivo = await lerArquivoDeSaida({ tenantId, arquivoId });

  // O tipo vale pelos bytes, não pelo MIME que o cliente declara.
  if (!conteudoBate(arquivo.conteudo, ASSINATURA_DO_PDF)) {
    return { motivo: MOTIVOS_DO_DOCUMENTO.TIPO_INVALIDO };
  }

  if (arquivo.tamanho > LIMITES.BYTES) {
    return { motivo: MOTIVOS_DO_DOCUMENTO.GRANDE_DEMAIS };
  }

  const extracao = await extrairPdfIsolado(arquivo.conteudo);

  if ('motivo' in extracao) {
    return extracao;
  }

  const leitura = lerDocumento(extracao);

  return leitura ? { leitura } : { motivo: MOTIVOS_DO_DOCUMENTO.SEM_TEXTO };
}

/**
 * @param {{ tenantId: string, mensagemId: string }} dados o job da fila
 * @param {{ tentativaFinal?: boolean }} [opcoes]
 * @returns {Promise<{
 *   resultado: 'lida' | 'nao_lida' | 'desligado' | 'ja_resolvida' | 'mensagem_ausente',
 *   motivo?: string,
 * }>}
 */
export async function lerDocumentoDaMensagem(
  { tenantId, mensagemId },
  { tentativaFinal = false } = {},
) {
  const mensagem = await buscarMensagemParaLer(tenantId, mensagemId, ORIGEM);

  if (!mensagem) {
    return { resultado: 'mensagem_ausente' };
  }

  if (!mensagem.ligado) {
    return { resultado: 'desligado' };
  }

  const documentoRecebido =
    mensagem.tipo === TIPO_DOCUMENTO && mensagem.direcao === DIRECAO_ENTRADA;

  if (
    !documentoRecebido ||
    !mensagem.arquivoId ||
    mensagem.erroCodigo !== null ||
    mensagem.jaResolvida
  ) {
    return { resultado: 'ja_resolvida' };
  }

  const { conversaId, arquivoId } = mensagem;
  const naoLida = async (/** @type {string} */ motivo) => {
    await gravarNaoLida(tenantId, { conversaId, mensagemId, motivo, origem: ORIGEM });

    console.warn(
      `${PREFIXO_DO_LOG} leitura do documento da mensagem ${mensagemId} (tenant ${tenantId}) não feita: ${motivo}`,
    );

    return { resultado: /** @type {const} */ ('nao_lida'), motivo };
  };

  const limite = await limiteAtingido(tenantId, conversaId);

  if (limite) {
    return naoLida(limite);
  }

  try {
    const lido = await baixarELer(tenantId, arquivoId);

    if ('motivo' in lido) {
      return await naoLida(lido.motivo);
    }

    const gravou = await gravarLeitura(tenantId, {
      conversaId,
      mensagemId,
      ...lido.leitura,
      origem: ORIGEM,
    });

    if (!gravou) {
      return { resultado: 'ja_resolvida' };
    }

    await avisarSemFalhar(tenantId, conversaId, TIPOS_DE_AVISO.CONVERSA, { mensagemId });
    await pedirRespostaDoBot({ tenantId, mensagemId, aposTranscricao: true });

    return { resultado: 'lida' };
  } catch (erro) {
    const final = ehDefinitivo(erro);

    if (!final && !tentativaFinal) {
      throw erro;
    }

    const resultado = await naoLida(MOTIVOS_DO_DOCUMENTO.FALHOU);

    if (final) {
      throw new UnrecoverableError(codigoDoErro(erro));
    }

    return resultado;
  }
}
