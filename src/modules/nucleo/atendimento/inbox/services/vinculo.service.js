/**
 * @file Vínculo manual da conversa a uma pessoa do CRM (S1-E06): busca as candidatas pela API
 * pública do CRM, confere quem pode ver a conversa e grava o vínculo onde ainda não há pessoa.
 * Não decide permissão de pessoa: isso é do CRM (`buscarPessoasParaVinculo`).
 * @layer service
 */
import { erroDeConflito, erroNaoEncontrado } from '#core/errors/app-error.js';
import { obterApiPublica } from '#core/registry/modules.js';
import { DEPENDENCIAS_DO_CRM } from '#modules/nucleo/atendimento/constants.js';

import { buscarConversaParaVinculo, gravarVinculo } from '../adapters/vinculo.repository.js';
import { TIPOS_DE_AVISO } from '../constants.js';
import { avisarConversa } from '../tempo-real.publico.js';
import { podeVerConversa } from '../visibilidade.js';

/**
 * Quem age no inbox: o usuário logado. `origem: 'usuario'` é o que o CRM (C2) aceita como
 * equipe; o BOT nunca passa por aqui.
 *
 * @typedef {{ tenantId: string, userId: string, role: string }} Leitor
 */

/** Origem do ator humano no C2 do CRM (`ORIGENS_ATOR.USUARIO`). */
const ORIGEM_HUMANA = 'usuario';

/** @param {Leitor} leitor */
function atorDoLeitor(leitor) {
  return {
    tenantId: leitor.tenantId,
    usuarioId: leitor.userId,
    papel: leitor.role,
    origem: ORIGEM_HUMANA,
  };
}

/** @returns {ReturnType<typeof obterApiPublica>} */
const apiDoCrm = () => obterApiPublica(DEPENDENCIAS_DO_CRM.MODULO);

/**
 * A conversa existe no tenant e o leitor pode vê-la (EQP-06). Fora disso, 404: não se revela
 * a conversa de outro.
 *
 * @param {Leitor} leitor
 * @param {string} conversaId
 */
async function conversaVisivel(leitor, conversaId) {
  const conversa = await buscarConversaParaVinculo(leitor.tenantId, conversaId);

  if (!conversa || !podeVerConversa({ usuarioId: leitor.userId, papel: leitor.role }, conversa)) {
    throw erroNaoEncontrado('Conversa não encontrada');
  }

  return conversa;
}

/**
 * Candidatas ao vínculo: a busca livre ou os `ids` que a identificação devolveu.
 *
 * @param {Leitor} leitor
 * @param {string} conversaId
 * @param {{ busca?: string, ids?: string[], limite?: number }} filtro
 */
export async function buscarPessoasDaConversa(leitor, conversaId, filtro) {
  await conversaVisivel(leitor, conversaId);

  return apiDoCrm().buscarPessoasParaVinculo(atorDoLeitor(leitor), filtro);
}

/**
 * Vincula a conversa e o contato à pessoa escolhida. Regras:
 * - a pessoa tem de aparecer na API do CRM para o leitor (lixeira, anonimizada e pipeline oculto
 *   viram 404; arquivada entra, com a situação);
 * - contato ou conversa já ligados a OUTRA pessoa: 409, nada é trocado;
 * - já ligada a esta mesma pessoa: sucesso sem gravar e sem aviso;
 * - ao gravar, avisa as telas (`conversa`), que releem pela API.
 *
 * @param {Leitor} leitor
 * @param {string} conversaId
 * @param {string} pessoaId
 * @returns {Promise<{ conversaId: string, pessoaId: string, alterou: boolean }>}
 */
export async function vincularPessoaAConversa(leitor, conversaId, pessoaId) {
  const conversa = await conversaVisivel(leitor, conversaId);
  const { itens } = await apiDoCrm().buscarPessoasParaVinculo(atorDoLeitor(leitor), {
    ids: [pessoaId],
  });

  if (!itens.some((item) => item.pessoaId === pessoaId)) {
    throw erroNaoEncontrado('Pessoa não encontrada');
  }

  if (ligadoAOutra(conversa.leadId, pessoaId) || ligadoAOutra(conversa.contatoLeadId, pessoaId)) {
    throw erroDeConflito('pessoaId', 'A conversa já está ligada a outra pessoa');
  }

  if (conversa.leadId === pessoaId && conversa.contatoLeadId === pessoaId) {
    return { conversaId, pessoaId, alterou: false };
  }

  await gravarVinculo(leitor.tenantId, {
    conversaId,
    contatoId: conversa.contatoId,
    pessoaId,
    usuarioId: leitor.userId,
  });

  await avisarConversa(leitor.tenantId, conversaId, TIPOS_DE_AVISO.CONVERSA);

  return { conversaId, pessoaId, alterou: true };
}

/**
 * @param {string | null} atual
 * @param {string} pessoaId
 */
const ligadoAOutra = (atual, pessoaId) => atual !== null && atual !== pessoaId;
