/**
 * @file Transcrição do áudio de uma mensagem recebida (S1-C05, ENT-02, INB-22).
 */
import { UnrecoverableError } from 'bullmq';

import { TIPOS_ACEITOS } from '#core/armazenamento/constants.js';
import { AppError } from '#core/errors/app-error.js';

import {
  buscarMensagemParaTranscrever,
  gravarTranscricao,
  marcarTranscricaoNaoFeita,
} from '../adapters/transcricao.repository.js';
import { pedirRespostaDoBot } from '../bot/services/pedido.service.js';
import { lerArquivoDeSaida } from '../canais/arquivo-de-saida.js';
import { TIPOS_DE_AVISO } from '../inbox/tempo-real.publico.js';
import { LIMITE_DO_AUDIO, MOTIVOS_DA_TRANSCRICAO } from '../transcricao/constants.js';
import { avisarSemFalhar } from './avisar-conversa.service.js';
import { transcreverAudioIA } from './ia.service.js';

/**
 * SERVICE: o job da fila `atendimento-transcricao`. Roda depois que o áudio
 * recebido foi guardado (C5) e grava o texto em `mensagens.transcricao`,
 * para o inbox mostrar abaixo do player.
 *
 * - Idempotente: mensagem com texto, sem arquivo, que não é áudio recebido ou
 *   já marcada com motivo não faz nada.
 * - Texto gravado pede a rodada do bot da mensagem: a pedida na entrada
 *   costuma rodar antes do texto existir e é ignorada (`sem_texto`). Job
 *   refeito com o texto já gravado pede de novo. Quem garante uma resposta só
 *   é a rodada (uma por mensagem), que também ignora a mensagem já superada
 *   e a rajada já respondida (R-27: o texto que chegou junto espera este
 *   áudio até o teto e, se cansou de esperar, a rodada dele é a da rajada).
 * - Lê os bytes pelo C5 com o ator `sistema` (liberado por `autorizarArquivo`).
 * - Passa por `transcreverAudioIA`: o teto é conferido antes do provedor e os
 *   minutos são registrados. Teto atingido (`semIA`) não é falha: não
 *   transcreve, não marca (o teto é do mês; só vira texto de novo se alguém
 *   reenfileirar) e o job termina.
 * - Áudio acima de `LIMITE_DO_AUDIO` não é enviado ao provedor: marca
 *   `erro_codigo = 'transcricao_acima_do_limite'`.
 * - Provedor: falha transitória relança (o BullMQ tenta de novo); definitiva
 *   vira `UnrecoverableError` e marca `transcricao_falhou`. Esgotadas as
 *   tentativas, também marca. O motivo não guarda texto do provedor.
 * - Log só com ids e códigos; nunca áudio nem texto.
 */

const PREFIXO_DO_LOG = '[atendimento]';
const TIPO_AUDIO = 'audio';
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

/**
 * Erro que não melhora tentando de novo: provedor que recusou o áudio
 * (`transitorio: false`) ou arquivo que o C5 não entrega (4xx, retenção,
 * permissão). Rede e 5xx do armazenamento e do provedor repetem.
 *
 * @param {unknown} erro
 */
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
 * @param {string} mime
 * @param {string} mensagemId
 */
function nomeDoArquivo(mime, mensagemId) {
  const extensao = Object.hasOwn(TIPOS_ACEITOS, mime) ? TIPOS_ACEITOS[mime].extensoes[0] : 'ogg';

  return `${mensagemId}.${extensao}`;
}

/**
 * @param {{ tenantId: string, mensagemId: string }} dados o job da fila `atendimento-transcricao`
 * @param {{ tentativaFinal?: boolean }} [opcoes]
 * @returns {Promise<{
 *   resultado: 'transcrita' | 'ja_resolvida' | 'mensagem_ausente' | 'sem_ia' | 'acima_do_limite',
 *   motivo?: string,
 * }>}
 */
export async function transcreverMensagem(
  { tenantId, mensagemId },
  { tentativaFinal = false } = {},
) {
  const mensagem = await buscarMensagemParaTranscrever(tenantId, mensagemId);

  if (!mensagem) {
    return { resultado: 'mensagem_ausente' };
  }

  const audioRecebido = mensagem.tipo === TIPO_AUDIO && mensagem.direcao === DIRECAO_ENTRADA;
  const pedirRodada = () => pedirRespostaDoBot({ tenantId, mensagemId, aposTranscricao: true });

  // O texto já está lá: se a execução anterior caiu antes de pedir a rodada, pede agora.
  if (audioRecebido && mensagem.transcricao !== null) {
    await pedirRodada();

    return { resultado: 'ja_resolvida' };
  }

  if (!audioRecebido || !mensagem.arquivoId || mensagem.erroCodigo !== null) {
    return { resultado: 'ja_resolvida' };
  }

  try {
    const arquivo = await lerArquivoDeSaida({ tenantId, arquivoId: mensagem.arquivoId });

    if (arquivo.tamanho > LIMITE_DO_AUDIO.BYTES) {
      await marcarTranscricaoNaoFeita(tenantId, mensagemId, MOTIVOS_DA_TRANSCRICAO.ACIMA_DO_LIMITE);

      console.warn(
        `${PREFIXO_DO_LOG} transcrição da mensagem ${mensagemId} (tenant ${tenantId}) não feita: ${MOTIVOS_DA_TRANSCRICAO.ACIMA_DO_LIMITE}`,
      );

      return { resultado: 'acima_do_limite' };
    }

    const resposta = await transcreverAudioIA({
      tenantId,
      conversaId: mensagem.conversaId,
      mensagemId,
      audio: {
        buffer: arquivo.conteudo,
        mime: arquivo.mime,
        nome: nomeDoArquivo(arquivo.mime, mensagemId),
      },
    });

    if (resposta.semIA) {
      return { resultado: 'sem_ia', motivo: resposta.motivo };
    }

    const texto = resposta.texto.trim();

    // Áudio sem fala: nada a guardar (o uso já foi registrado).
    const gravou = texto ? await gravarTranscricao(tenantId, mensagemId, texto) : false;

    if (texto && !gravou) {
      return { resultado: 'ja_resolvida' };
    }

    if (gravou) {
      await avisarSemFalhar(tenantId, mensagem.conversaId, TIPOS_DE_AVISO.CONVERSA);
      await pedirRodada();
    }

    return { resultado: 'transcrita' };
  } catch (erro) {
    const final = ehDefinitivo(erro);
    const codigo = codigoDoErro(erro);

    if (final || tentativaFinal) {
      await marcarTranscricaoNaoFeita(tenantId, mensagemId, MOTIVOS_DA_TRANSCRICAO.FALHOU);

      console.warn(
        `${PREFIXO_DO_LOG} transcrição da mensagem ${mensagemId} (tenant ${tenantId}) falhou: ${codigo}`,
      );
    }

    if (final) {
      throw new UnrecoverableError(codigo);
    }

    throw erro;
  }
}
