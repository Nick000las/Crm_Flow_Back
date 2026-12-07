/**
 * @file Aviso do inbox quando o CRM recusa uma escrita do BOT por pessoa arquivada (S1-B11, C3 v2
 * e C12). O CRM não conhece o atendimento: ele só devolve o 409 com `details.motivo`; quem chamou
 * o CRM (o bot, ou o que o orquestra) passa o erro por aqui. Nunca lança.
 * @layer service
 */
import { AppError } from '#core/errors/app-error.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { listarConversasAbertasDaPessoa } from '../adapters/conversas-da-pessoa.repository.js';
import { CODIGOS_DE_AVISO, TIPOS_DE_AVISO } from '../inbox/tempo-real.publico.js';
import { avisarSemFalhar } from './avisar-conversa.service.js';

/** `details.motivo` do 409 do CRM para pessoa arquivada (C3 v2). */
const MOTIVO_PESSOA_ARQUIVADA = 'pessoa_arquivada';

/**
 * O erro é a recusa do CRM por pessoa arquivada (409 com `details.motivo: 'pessoa_arquivada'`)?
 *
 * @param {unknown} erro
 * @returns {boolean}
 */
export function ehRecusaPorPessoaArquivada(erro) {
  return (
    erro instanceof AppError &&
    erro.statusCode === HTTP_STATUS.CONFLICT &&
    /** @type {{ motivo?: string } | undefined} */ (erro.details)?.motivo ===
      MOTIVO_PESSOA_ARQUIVADA
  );
}

/**
 * Avisa o inbox (`aviso` com `codigo: 'pessoa_arquivada'`) em cada conversa não resolvida da
 * pessoa. Nunca lança: falha na busca ou no aviso vira log só com ids.
 *
 * @param {string} tenantId
 * @param {string} pessoaId
 * @returns {Promise<void>}
 */
export async function avisarPessoaArquivada(tenantId, pessoaId) {
  try {
    const conversas = await listarConversasAbertasDaPessoa(tenantId, pessoaId);

    for (const conversaId of conversas) {
      await avisarSemFalhar(tenantId, conversaId, TIPOS_DE_AVISO.AVISO, {
        codigo: CODIGOS_DE_AVISO.PESSOA_ARQUIVADA,
      });
    }
  } catch {
    console.error(
      `[atendimento] aviso de pessoa arquivada não entregue: pessoa ${pessoaId} (tenant ${tenantId}): falha inesperada`,
    );
  }
}

/**
 * Para o `catch` de toda escrita do BOT no CRM: se o erro é a recusa por pessoa arquivada, avisa
 * o inbox e devolve `true` (o chamador trata como "escrita recusada, nada gravado"); senão
 * devolve `false` e o chamador segue com o tratamento de sempre.
 *
 * @param {unknown} erro
 * @param {string} tenantId
 * @param {string} pessoaId
 * @returns {Promise<boolean>}
 */
export async function avisarSeRecusadaPorPessoaArquivada(erro, tenantId, pessoaId) {
  if (!ehRecusaPorPessoaArquivada(erro)) {
    return false;
  }

  await avisarPessoaArquivada(tenantId, pessoaId);

  return true;
}
