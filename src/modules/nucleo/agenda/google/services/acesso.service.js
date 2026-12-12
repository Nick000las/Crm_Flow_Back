/**
 * @file SERVICE: o access token de uma conexão com o Google, pronto para uso (S2-B04). Decifra
 * o guardado; se venceu (ou vai vencer), renova com o refresh token, cifra e grava de novo
 * (recifrando o refresh com a chave atual na rotação). Se o Google recusa o refresh token, a
 * conexão vira `reautorizar` (com auditoria) e sai `ErroDoGoogle` de token inválido: nunca 500.
 */
import {
  atualizarAccessToken,
  marcarConexaoParaReautorizar,
} from '../adapters/google.repository.js';
import {
  AUDITORIA_DO_GOOGLE,
  ESTADOS_DA_CONEXAO,
  TEMPOS_DO_GOOGLE,
  TIPOS_DE_ERRO_DO_GOOGLE,
} from '../constants.js';
import { codigoDoErroDoGoogle, ErroDoGoogle, tokenInvalido } from '../erro-do-google.js';
import { configuracaoDoGoogle, obterProvedorDoGoogle } from '../provedor.js';
import { cifrarToken, decifrarToken, precisaRecifrar } from './segredos.js';

const MS_POR_SEGUNDO = 1000;

/**
 * A conexão para reautorizar, uma vez só (com a linha de auditoria).
 *
 * @param {string} tenantId
 * @param {string} conexaoId
 * @param {unknown} erro
 */
export function marcarParaReautorizar(tenantId, conexaoId, erro) {
  return marcarConexaoParaReautorizar(tenantId, conexaoId, {
    codigo: codigoDoErroDoGoogle(erro),
    acaoDeAuditoria: AUDITORIA_DO_GOOGLE.REAUTORIZAR,
    entidadeDeAuditoria: AUDITORIA_DO_GOOGLE.ENTIDADE,
  });
}

/**
 * O access token válido da conexão. Lança `ErroDoGoogle` (token inválido quando a conexão está
 * ou ficou em `reautorizar`; transitório quando o Google não respondeu).
 *
 * @param {string} tenantId
 * @param {import('../adapters/google.repository.js').ConexaoRow} conexao
 * @param {{ agora?: Date, forcarRenovacao?: boolean }} [opcoes]
 * @returns {Promise<string>}
 */
export async function tokenDeAcesso(tenantId, conexao, opcoes = {}) {
  const agora = opcoes.agora ?? new Date();
  const config = configuracaoDoGoogle();

  if (!config || conexao.estado !== ESTADOS_DA_CONEXAO.CONECTADA) {
    throw new ErroDoGoogle(TIPOS_DE_ERRO_DO_GOOGLE.TOKEN_INVALIDO);
  }

  const vence = conexao.access_expira_em ? new Date(conexao.access_expira_em).getTime() : 0;
  const valido =
    !opcoes.forcarRenovacao &&
    conexao.access_token_cifrado &&
    vence - TEMPOS_DO_GOOGLE.MARGEM_DO_TOKEN_MS > agora.getTime() &&
    !precisaRecifrar(conexao.chave_versao);

  if (valido) {
    return decifrarToken(
      /** @type {string} */ (conexao.access_token_cifrado),
      conexao.chave_versao,
    );
  }

  const refreshToken = decifrarToken(conexao.refresh_token_cifrado, conexao.chave_versao);
  let renovado;

  try {
    renovado = await obterProvedorDoGoogle().renovar({ config, refreshToken });
  } catch (erro) {
    if (tokenInvalido(erro)) {
      await marcarParaReautorizar(tenantId, conexao.id, erro);
    }

    throw erro;
  }

  const access = cifrarToken(renovado.accessToken);
  const recifrar = precisaRecifrar(conexao.chave_versao);

  await atualizarAccessToken(tenantId, conexao.id, {
    accessCifrado: access.cifrado,
    accessExpiraEm: new Date(agora.getTime() + renovado.expiraEmSegundos * MS_POR_SEGUNDO),
    chaveVersao: access.versao,
    refreshCifrado: recifrar ? cifrarToken(refreshToken).cifrado : null,
  });

  return renovado.accessToken;
}

/**
 * Chama o Google com o access token da conexão. Um 401 com token que parecia válido (revogado
 * no meio do caminho) renova uma vez e repete; se o refresh também é recusado, a conexão vira
 * `reautorizar` e o erro sobe.
 *
 * @template T
 * @param {string} tenantId
 * @param {import('../adapters/google.repository.js').ConexaoRow} conexao
 * @param {(accessToken: string) => Promise<T>} chamada
 * @param {{ agora?: Date }} [opcoes]
 * @returns {Promise<T>}
 */
export async function comTokenDeAcesso(tenantId, conexao, chamada, opcoes = {}) {
  const token = await tokenDeAcesso(tenantId, conexao, opcoes);

  try {
    return await chamada(token);
  } catch (erro) {
    if (!tokenInvalido(erro)) {
      throw erro;
    }
  }

  const renovado = await tokenDeAcesso(tenantId, conexao, { ...opcoes, forcarRenovacao: true });

  try {
    return await chamada(renovado);
  } catch (erro) {
    if (tokenInvalido(erro)) {
      await marcarParaReautorizar(tenantId, conexao.id, erro);
    }

    throw erro;
  }
}
