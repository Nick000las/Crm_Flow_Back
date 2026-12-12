/**
 * @file Leitura da imagem de uma mensagem recebida (S2-D05, ENT-04).
 */
import { UnrecoverableError } from 'bullmq';

import { AppError } from '#core/errors/app-error.js';
import { pedirRespostaDoBot } from '#modules/nucleo/atendimento/bot/services/pedido.service.js';
import { lerArquivoDeSaida } from '#modules/nucleo/atendimento/canais/arquivo-de-saida.js';
import { TIPOS_DE_AVISO } from '#modules/nucleo/atendimento/inbox/tempo-real.publico.js';
import { avisarSemFalhar } from '#modules/nucleo/atendimento/services/avisar-conversa.service.js';
import { descreverImagemIA } from '#modules/nucleo/atendimento/services/ia.service.js';

import {
  buscarMensagemParaLer,
  contarLeituras,
  gravarLeitura,
  gravarNaoLida,
} from '../adapters/imagens.repository.js';
import { LIMITES_DA_LEITURA_DE_IMAGEM, MOTIVOS_DA_LEITURA } from '../constants.js';
import { INSTRUCAO_DA_VISAO, lerRespostaDaVisao, tipoPelaAssinatura } from '../leitura.js';

/**
 * SERVICE: o job da fila `atendimento-leitura-de-imagem`. Roda depois que a imagem recebida foi
 * guardada (C5) e grava a leitura (tipo, resumo, texto lido, valor e data do comprovante) em
 * `leituras_de_imagem`, para o inbox mostrar a nota abaixo da foto e para a rodada do bot ler como
 * DADO.
 *
 * - Desligado por padrão: sem a chave do tenant (`config_bot.entender_imagens`), não faz nada e não
 *   grava (a rodada do bot não espera).
 * - Idempotente: mensagem que não é imagem recebida, sem arquivo, já lida ou já marcada não faz nada.
 * - Limites ANTES do provedor (custo): tamanho (`LIMITES_DA_LEITURA_DE_IMAGEM.BYTES`), tipo pela
 *   assinatura dos bytes (JPEG, PNG, WebP), imagens por conversa na hora e por tenant no dia.
 *   Acima de qualquer um: grava `nao_lida` com o motivo e o bot segue sem a imagem.
 * - Passa por `descreverImagemIA`: teto de IA do C6 conferido antes do provedor, tokens medidos no
 *   `uso_ia`. Sem a visão configurada ou com o teto atingido: `nao_lida`, sem erro.
 * - Falha transitória do provedor relança (o BullMQ tenta de novo); definitiva, ou na última
 *   tentativa, grava `nao_lida` (`falhou`) e termina.
 * - Resposta que não é o JSON esperado: `nao_lida` (`falhou`).
 * - Tudo que é gravado já passou pelo mascaramento do C11 (`lerRespostaDaVisao`).
 * - A leitura gravada pede a rodada do bot da mensagem (como a transcrição): o bot a lê como dado,
 *   nunca confirma pagamento por ela, e nada muda de etapa.
 * - Log só com ids e códigos; nunca a imagem nem o que foi lido.
 */

const PREFIXO_DO_LOG = '[atendimento]';
const TIPO_IMAGEM = 'imagem';
const DIRECAO_ENTRADA = 'entrada';

/** @param {unknown} erro */
function codigoDoErro(erro) {
  if (erro instanceof AppError) {
    return erro.code;
  }

  const { codigo, name } = /** @type {{ codigo?: unknown, name?: unknown }} */ (erro ?? {});

  if (typeof codigo === 'string' && codigo) {
    return codigo;
  }

  return typeof name === 'string' && name ? name : 'erro';
}

/** @param {unknown} erro */
function ehDefinitivo(erro) {
  const { transitorio, classe } = /** @type {{ transitorio?: unknown, classe?: unknown }} */ (
    erro ?? {}
  );

  if (typeof transitorio === 'boolean') {
    return !transitorio;
  }

  return classe === 'definitivo';
}

/**
 * @param {{ tenantId: string, mensagemId: string }} dados o job da fila
 * @param {{ tentativaFinal?: boolean, provedor?: import('#modules/nucleo/atendimento/services/ia.service.js').ProvedorDeVisao,
 *   config?: object }} [opcoes]  `provedor` e `config` só nos testes
 * @returns {Promise<{
 *   resultado: 'lida' | 'nao_lida' | 'desligado' | 'ja_resolvida' | 'mensagem_ausente',
 *   motivo?: string,
 * }>}
 */
export async function lerImagemDaMensagem(
  { tenantId, mensagemId },
  { tentativaFinal = false, provedor, config } = {},
) {
  const mensagem = await buscarMensagemParaLer(tenantId, mensagemId);

  if (!mensagem) {
    return { resultado: 'mensagem_ausente' };
  }

  if (!mensagem.ligado) {
    return { resultado: 'desligado' };
  }

  const imagemRecebida = mensagem.tipo === TIPO_IMAGEM && mensagem.direcao === DIRECAO_ENTRADA;

  if (
    !imagemRecebida ||
    !mensagem.arquivoId ||
    mensagem.erroCodigo !== null ||
    mensagem.jaResolvida
  ) {
    return { resultado: 'ja_resolvida' };
  }

  const { conversaId, arquivoId } = mensagem;
  const naoLida = async (/** @type {string} */ motivo) => {
    await gravarNaoLida(tenantId, { conversaId, mensagemId, motivo });
    // A rodada que espera esta leitura volta sozinha na próxima conferência (R-27) e, com a linha
    // `nao_lida`, responde só com o que tem.

    console.warn(
      `${PREFIXO_DO_LOG} leitura da imagem da mensagem ${mensagemId} (tenant ${tenantId}) não feita: ${motivo}`,
    );

    return { resultado: /** @type {const} */ ('nao_lida'), motivo };
  };

  const feitas = await contarLeituras(tenantId, conversaId);

  if (feitas.naConversaNaHora >= LIMITES_DA_LEITURA_DE_IMAGEM.POR_CONVERSA_NA_HORA) {
    return naoLida(MOTIVOS_DA_LEITURA.LIMITE_DA_CONVERSA);
  }

  if (feitas.noTenantNoDia >= LIMITES_DA_LEITURA_DE_IMAGEM.POR_TENANT_NO_DIA) {
    return naoLida(MOTIVOS_DA_LEITURA.LIMITE_DO_DIA);
  }

  try {
    const arquivo = await lerArquivoDeSaida({ tenantId, arquivoId });

    if (arquivo.tamanho > LIMITES_DA_LEITURA_DE_IMAGEM.BYTES) {
      return await naoLida(MOTIVOS_DA_LEITURA.ACIMA_DO_LIMITE);
    }

    // O tipo vale pelos bytes, não pelo MIME que o cliente ou o arquivo declaram.
    const mime = tipoPelaAssinatura(arquivo.conteudo);

    if (!mime) {
      return await naoLida(MOTIVOS_DA_LEITURA.TIPO_INVALIDO);
    }

    const resposta = await descreverImagemIA(
      {
        tenantId,
        conversaId,
        instrucao: INSTRUCAO_DA_VISAO,
        imagem: { buffer: arquivo.conteudo, mime },
        maxTokens: LIMITES_DA_LEITURA_DE_IMAGEM.MAX_TOKENS,
      },
      { provedor, config },
    );

    if (resposta.semIA) {
      return await naoLida(
        resposta.motivo === MOTIVOS_DA_LEITURA.SEM_VISAO
          ? MOTIVOS_DA_LEITURA.SEM_VISAO
          : MOTIVOS_DA_LEITURA.SEM_IA,
      );
    }

    const leitura = lerRespostaDaVisao(resposta.texto);

    if (!leitura) {
      return await naoLida(MOTIVOS_DA_LEITURA.FALHOU);
    }

    const gravou = await gravarLeitura(tenantId, {
      conversaId,
      mensagemId,
      ...leitura,
      modelo: resposta.modelo,
      tokensEntrada: resposta.tokens.entrada,
      tokensSaida: resposta.tokens.saida,
    });

    if (!gravou) {
      return { resultado: 'ja_resolvida' };
    }

    await avisarSemFalhar(tenantId, conversaId, TIPOS_DE_AVISO.CONVERSA, { mensagemId });
    await pedirRespostaDoBot({ tenantId, mensagemId, aposTranscricao: true });

    return { resultado: 'lida' };
  } catch (erro) {
    const final = ehDefinitivo(erro);
    const codigo = codigoDoErro(erro);

    if (final || tentativaFinal) {
      await naoLida(MOTIVOS_DA_LEITURA.FALHOU);

      console.warn(
        `${PREFIXO_DO_LOG} leitura da imagem da mensagem ${mensagemId} (tenant ${tenantId}) falhou: ${codigo}`,
      );
    }

    if (final) {
      throw new UnrecoverableError(codigo);
    }

    if (tentativaFinal) {
      return { resultado: 'nao_lida', motivo: MOTIVOS_DA_LEITURA.FALHOU };
    }

    throw erro;
  }
}
