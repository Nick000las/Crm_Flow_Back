/**
 * @file SERVICE: a tela do dono para o link público de autoagendamento (S3-B01). Lista os links
 * vigentes (com o endereço, que só o dono e o master veem), liga (criando na primeira vez),
 * desliga e revoga. Desligado por padrão: nada é público até o dono ligar.
 */
import { erroDeValidacao, erroNaoEncontrado } from '#core/errors/app-error.js';

import {
  buscarLink,
  ligarOuCriarLink,
  listarLinksVigentes,
  mudarLigado,
  revogarLinkVigente,
} from '../adapters/agenda-links.repository.js';
import { buscarRecurso } from '../adapters/agenda-recursos.repository.js';
import { TIPOS_RECURSO } from '../constants.js';
import { ESCOPOS_DO_LINK } from '../constants/link-de-agendamento.js';
import {
  cifrarTokenDoLink,
  decifrarTokenDoLink,
  gerarTokenDoLink,
  hashDoTokenDoLink,
  urlDoLinkDeAgendamento,
} from './token-do-link.js';

/** O tipo de recurso que cada escopo exige. */
const TIPO_DO_ESCOPO = Object.freeze({
  [ESCOPOS_DO_LINK.UNIDADE]: TIPOS_RECURSO.UNIDADE,
  [ESCOPOS_DO_LINK.PROFISSIONAL]: TIPOS_RECURSO.PROFISSIONAL,
});

const erroLinkNaoEncontrado = () => erroNaoEncontrado('Link de agendamento não encontrado');

/**
 * @param {import('../adapters/agenda-links.repository.js').LinkRow} linha
 */
function paraApi(linha) {
  return {
    id: linha.id,
    escopo: linha.escopo,
    recurso: linha.recurso_id
      ? {
          id: linha.recurso_id,
          nome: linha.recurso_nome,
          tipo: linha.recurso_tipo,
          ativo: Boolean(linha.recurso_ativo),
        }
      : null,
    ligado: linha.ligado,
    url: urlDoLinkDeAgendamento(decifrarTokenDoLink(linha.token_cifrado)),
    criadoEm: linha.created_at,
    atualizadoEm: linha.updated_at,
  };
}

/**
 * Os links vigentes (ligados ou desligados), o da empresa primeiro.
 *
 * @param {string} tenantId
 */
export async function listarLinksDeAgendamento(tenantId) {
  return { itens: (await listarLinksVigentes(tenantId)).map(paraApi) };
}

/**
 * O recurso do escopo: do tipo certo, deste tenant e ativo. A empresa não tem recurso.
 *
 * @param {string} tenantId
 * @param {string} escopo
 * @param {string | null | undefined} recursoId
 * @returns {Promise<string | null>}
 */
async function recursoDoEscopo(tenantId, escopo, recursoId) {
  if (escopo === ESCOPOS_DO_LINK.EMPRESA) {
    if (recursoId) {
      throw erroDeValidacao('recursoId', 'O link da empresa não leva recurso');
    }

    return null;
  }

  const recurso = recursoId ? await buscarRecurso(tenantId, recursoId) : null;

  if (!recurso || recurso.tipo !== TIPO_DO_ESCOPO[escopo]) {
    throw erroDeValidacao(
      'recursoId',
      escopo === ESCOPOS_DO_LINK.UNIDADE
        ? 'Escolha uma unidade desta empresa'
        : 'Escolha um profissional desta empresa',
    );
  }

  if (!recurso.ativo) {
    throw erroDeValidacao('recursoId', 'O recurso está inativo');
  }

  return recurso.id;
}

/**
 * Liga o link do escopo. Sem link vigente, cria um com token novo; com um desligado, religa o
 * mesmo endereço. A chave do ambiente é conferida antes de gravar.
 *
 * @param {string} tenantId
 * @param {{ escopo: string, recursoId?: string | null }} pedido
 * @param {string | null} usuarioId
 */
export async function ligarLinkDeAgendamento(tenantId, pedido, usuarioId) {
  const recursoId = await recursoDoEscopo(tenantId, pedido.escopo, pedido.recursoId);
  const token = gerarTokenDoLink();
  const { id, criado } = await ligarOuCriarLink(tenantId, {
    escopo: pedido.escopo,
    recursoId,
    tokenHash: hashDoTokenDoLink(token),
    tokenCifrado: cifrarTokenDoLink(token),
    usuarioId,
  });
  const linha = await buscarLink(tenantId, id);

  return { link: paraApi(/** @type {any} */ (linha)), criado };
}

/**
 * Desliga sem trocar o endereço: a página passa a dizer que o link não está disponível.
 *
 * @param {string} tenantId
 * @param {string} linkId
 */
export async function desligarLinkDeAgendamento(tenantId, linkId) {
  if (!(await mudarLigado(tenantId, linkId, false))) {
    throw erroLinkNaoEncontrado();
  }

  return { link: paraApi(/** @type {any} */ (await buscarLink(tenantId, linkId))) };
}

/**
 * Revoga para sempre (quem já tem o endereço não reserva mais). Ligar de novo gera outro.
 *
 * @param {string} tenantId
 * @param {string} linkId
 * @param {string | null} usuarioId
 */
export async function revogarLinkDeAgendamento(tenantId, linkId, usuarioId) {
  if (!(await revogarLinkVigente(tenantId, linkId, usuarioId))) {
    throw erroLinkNaoEncontrado();
  }

  return { id: linkId, revogado: true };
}
