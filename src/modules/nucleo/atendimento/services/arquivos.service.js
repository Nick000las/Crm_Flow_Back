/**
 * @file Serviço de controle de acesso a arquivos privados do módulo de atendimento.
 */
import { PAPEIS_DO_INBOX } from '#modules/nucleo/atendimento/inbox/constants.js';
import { podeVerArquivo } from '#modules/nucleo/atendimento/inbox/services/midia.service.js';
import { ROLES } from '#shared/constants/index.js';

import { MODULO_ATENDIMENTO } from '../constants.js';
import { solicitanteDoArquivo } from '../exportacao-do-titular/adapters/exportacao-do-titular.repository.js';

/**
 * Gancho `autorizarArquivo` do Atendimento (C5): quem pode ler a mídia de uma
 * conversa. O arquivo tem de ser do módulo `atendimento` e do tenant do ator.
 * Lê quem for:
 *
 * - uma pessoa do tenant (`origem: 'usuario'`, MASTER, DONO ou OPERADOR) que
 *   vê alguma conversa em que o arquivo foi usado, pela regra do EQP-06
 *   (`inbox/visibilidade.js`, S1-E05): a gestão vê tudo; o OPERADOR, as
 *   conversas suas e as sem dono. Arquivo ainda fora de mensagem (upload não
 *   enviado): só a gestão;
 * - o ator `sistema` (job interno, como o envio de mídia pelo canal, C9
 *   decisão 5). Esse ator só nasce no servidor, nunca de uma requisição.
 *
 * O BOT não lê mídia.
 *
 * @param {import('#core/types/module.js').Ator} ator
 * @param {{ arquivoId: string, tenantId: string, modulo: string }} arquivo
 * @returns {Promise<boolean>}
 */
export async function autorizarArquivo(ator, arquivo) {
  const doTenant =
    arquivo?.modulo === MODULO_ATENDIMENTO &&
    typeof ator?.tenantId === 'string' &&
    ator.tenantId === arquivo.tenantId;

  if (!doTenant) {
    return false;
  }

  // Exportação das conversas de um titular (S2-G11, LGPD): o arquivo é de quem pediu, e só do DONO.
  // Nem a equipe nem o sistema leem, mesmo que vejam as conversas.
  const exportacao = await solicitanteDoArquivo(arquivo.tenantId, arquivo.arquivoId);

  if (exportacao) {
    return (
      ator.origem === 'usuario' &&
      ator.papel === ROLES.DONO &&
      typeof ator.usuarioId === 'string' &&
      ator.usuarioId === exportacao.solicitadoPor
    );
  }

  if (ator.origem === 'sistema') {
    return true;
  }

  const pessoa =
    ator.origem === 'usuario' &&
    typeof ator.usuarioId === 'string' &&
    ator.usuarioId.length > 0 &&
    PAPEIS_DO_INBOX.includes(ator.papel);

  if (!pessoa) {
    return false;
  }

  return podeVerArquivo(
    { usuarioId: ator.usuarioId, papel: ator.papel },
    { tenantId: arquivo.tenantId, arquivoId: arquivo.arquivoId },
  );
}
