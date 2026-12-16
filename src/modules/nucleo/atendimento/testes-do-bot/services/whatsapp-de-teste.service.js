/**
 * @file O número de teste do dono no WhatsApp (S2-A17): cadastrar, trocar, remover e listar as
 * respostas do bot nessa conversa para o 👍/👎. A conversa do número de teste é respondida pelo bot
 * como as outras, mas a entrada não cria pessoa nem negócio no CRM para ela
 * (`whatsapp-de-teste.publico.js`). O número é DADO do dono: nunca vai ao log.
 * @layer service
 */
import {
  apagarNumeroDeTeste,
  gravarNumeroDeTeste,
  lerNumeroDeTeste,
  selecionarRespostasDoWhatsappDeTeste,
} from '../adapters/whatsapp-de-teste.repository.js';
import { LIMITES_DOS_TESTES as L, RESPOSTAS_DO_WHATSAPP_DE_TESTE } from '../constants.js';
import { variantesDoNumero } from '../whatsapp-de-teste.js';

const SEM_NUMERO = Object.freeze({ numero: null, cadastradoEm: null, cadastradoPorNome: null });

/** @param {string} tenantId */
export async function obterNumeroDeTeste(tenantId) {
  const linha = await lerNumeroDeTeste(tenantId);

  return linha ?? { ...SEM_NUMERO };
}

/**
 * @param {string} tenantId
 * @param {{ usuarioId: string }} ator
 * @param {string} numero  já normalizado (só dígitos com DDI)
 */
export async function definirNumeroDeTeste(tenantId, { usuarioId }, numero) {
  await gravarNumeroDeTeste(tenantId, { numero, usuarioId });

  return obterNumeroDeTeste(tenantId);
}

/** @param {string} tenantId */
export async function removerNumeroDeTeste(tenantId) {
  await apagarNumeroDeTeste(tenantId);

  return { ...SEM_NUMERO };
}

/**
 * As últimas respostas do bot na conversa do número de teste. Sem número cadastrado, lista vazia.
 *
 * @param {string} tenantId
 */
export async function listarRespostasDoWhatsappDeTeste(tenantId) {
  const cadastrado = await lerNumeroDeTeste(tenantId);

  if (!cadastrado) {
    return { itens: [] };
  }

  const linhas = await selecionarRespostasDoWhatsappDeTeste(
    tenantId,
    variantesDoNumero(cadastrado.numero),
    RESPOSTAS_DO_WHATSAPP_DE_TESTE,
  );

  return {
    itens: linhas.map(({ id, conteudo, recebidaEm, avaliacao }) => ({
      id,
      trechoDaResposta: (conteudo ?? '').slice(0, L.TRECHO_DA_RESPOSTA),
      recebidaEm,
      avaliacao,
    })),
  };
}
