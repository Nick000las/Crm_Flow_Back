/**
 * @file Assinatura do atendente (S2-G08, INB-08): o padrão do tenant (só o DONO muda) e a
 * preferência de cada atendente, que ganha do padrão. Quem envia é o envio manual: o bot e as
 * automações nunca assinam.
 * @layer service
 */
import { erroNaoEncontrado } from '#core/errors/app-error.js';

import {
  gravarPadraoDaAssinatura,
  gravarPreferenciaDaAssinatura,
  lerSituacaoDaAssinatura,
} from '../adapters/assinatura.repository.js';
import { aplicarAssinatura, assinaturaAtiva, nomeParaAssinatura } from '../assinatura.js';

/** @typedef {{ tenantId: string, userId: string, role: string }} Leitor */

const MENSAGEM_ATENDENTE_NAO_ENCONTRADO = 'Atendente não encontrado';

/**
 * @param {Leitor} leitor
 */
async function situacaoDoLeitor(leitor) {
  const situacao = await lerSituacaoDaAssinatura(leitor.tenantId, leitor.userId);

  if (!situacao) {
    throw erroNaoEncontrado(MENSAGEM_ATENDENTE_NAO_ENCONTRADO);
  }

  return situacao;
}

/**
 * GET /atendimento/assinatura: o padrão, a preferência de quem pergunta e o que vale para ele.
 *
 * @param {Leitor} leitor
 */
export async function obterAssinatura(leitor) {
  const situacao = await situacaoDoLeitor(leitor);

  return paraResposta(situacao);
}

/**
 * PUT /atendimento/assinatura (só DONO, pela rota): o padrão do tenant.
 *
 * @param {Leitor} leitor
 * @param {{ ativa: boolean }} entrada
 */
export async function definirPadraoDaAssinatura(leitor, { ativa }) {
  await gravarPadraoDaAssinatura(leitor.tenantId, { ativa, usuarioId: leitor.userId });

  return obterAssinatura(leitor);
}

/**
 * PUT /atendimento/assinatura/minha: a preferência de quem chama. `ativa: null` volta a seguir o
 * padrão do tenant.
 *
 * @param {Leitor} leitor
 * @param {{ ativa: boolean | null }} entrada
 */
export async function definirPreferenciaDaAssinatura(leitor, { ativa }) {
  await situacaoDoLeitor(leitor);
  await gravarPreferenciaDaAssinatura(leitor.tenantId, { usuarioId: leitor.userId, ativa });

  return obterAssinatura(leitor);
}

/**
 * O nome que assina a mensagem manual deste atendente, ou `null` se a assinatura não vale para
 * ele (ou ele não tem nome útil). Chamado pelo envio, antes de validar a mensagem.
 *
 * @param {string} tenantId
 * @param {string} usuarioId
 * @returns {Promise<string | null>}
 */
export async function nomeDaAssinaturaManual(tenantId, usuarioId) {
  const situacao = await lerSituacaoDaAssinatura(tenantId, usuarioId);

  if (!situacao || !assinaturaAtiva(situacao)) {
    return null;
  }

  return nomeParaAssinatura(situacao.nome);
}

/**
 * Texto de mensagem manual com a assinatura, quando ela vale. Sem assinatura, devolve o texto igual.
 *
 * @param {string} tenantId
 * @param {string} usuarioId
 * @param {string} texto
 * @returns {Promise<string>}
 */
export async function assinarTextoManual(tenantId, usuarioId, texto) {
  const nome = await nomeDaAssinaturaManual(tenantId, usuarioId);

  return nome ? aplicarAssinatura(texto, nome) : texto;
}

/**
 * @param {import('../adapters/assinatura.repository.js').SituacaoDaAssinatura} situacao
 */
function paraResposta(situacao) {
  const ativaParaVoce = assinaturaAtiva(situacao);

  return {
    padraoDoTenant: situacao.doTenant,
    preferenciaDoUsuario: situacao.doUsuario,
    ativaParaVoce,
    nomeNaAssinatura: ativaParaVoce ? nomeParaAssinatura(situacao.nome) : null,
  };
}
