/**
 * @file Autoriza a conexão no socket `/atendimento` (C12): usuário ativo do tenant, papel de
 * pessoa (MASTER, DONO, OPERADOR), módulo `atendimento` ativo e flag `atendimento.inbox` ligada.
 * @layer service
 */
import { AppError } from '#core/errors/app-error.js';
import { featureAtiva } from '#core/tenant/feature-flags.js';
import { moduloAtivo } from '#core/tenant/module-access.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { buscarUsuarioDaConexao } from '../adapters/tempo-real.repository.js';
import { ACESSO_AO_INBOX, ERROS_DO_SOCKET, PAPEIS_DO_INBOX } from '../constants.js';

function acessoNegado() {
  return new AppError({
    code: ERROS_DO_SOCKET.PROIBIDO,
    statusCode: HTTP_STATUS.FORBIDDEN,
    message: 'Acesso ao atendimento indisponível.',
  });
}

/**
 * Confere quem conecta e devolve o contexto com o papel ATUAL do banco (o do
 * token pode estar velho). As salas valem até a reconexão (D-C12-4).
 *
 * @param {{ tenantId: string, userId: string, role: string, exp: number }} identidade
 * @returns {Promise<{ tenantId: string, userId: string, role: string, exp: number }>}
 */
export async function autenticarConexao(identidade) {
  if (!PAPEIS_DO_INBOX.includes(identidade.role)) {
    throw acessoNegado();
  }

  const usuario = await buscarUsuarioDaConexao(identidade);

  if (!usuario || !PAPEIS_DO_INBOX.includes(usuario.role)) {
    throw acessoNegado();
  }

  const [modulo, flag] = await Promise.all([
    moduloAtivo(identidade.tenantId, ACESSO_AO_INBOX.MODULO),
    featureAtiva(identidade.tenantId, ACESSO_AO_INBOX.FLAG),
  ]);

  if (!modulo || !flag) {
    throw acessoNegado();
  }

  return { ...identidade, role: usuario.role };
}
