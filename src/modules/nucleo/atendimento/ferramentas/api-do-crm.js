/**
 * @file Porta das ferramentas do bot para o CRM (S2-A04 a S2-A06): a API pública do CRM (C3 v3) e
 * o gancho que pausa o bot na conversa. As ferramentas só falam com o CRM por aqui; nunca por
 * import de arquivo do módulo.
 */
import { obterApiPublica } from '#core/registry/modules.js';
import { DEPENDENCIAS_DO_CRM } from '#modules/nucleo/atendimento/constants.js';

import { CODIGOS_DA_FERRAMENTA } from './constants.js';
import { ErroDeFerramenta } from './erros.js';

/**
 * A API pública do CRM. Módulo fora do registro é falha da execução (nunca lança para a conversa).
 *
 * @returns {Record<string, (...args: any[]) => Promise<any>>}
 */
export function apiDoCrm() {
  try {
    return /** @type {any} */ (obterApiPublica(DEPENDENCIAS_DO_CRM.MODULO));
  } catch (erro) {
    throw new ErroDeFerramenta(CODIGOS_DA_FERRAMENTA.FALHA_NA_EXECUCAO, { cause: erro });
  }
}

/**
 * A pessoa da conversa. As ferramentas agem só nela: conversa sem pessoa do CRM não executa.
 *
 * @param {{ pessoaId: string | null }} ctx
 * @returns {string}
 */
export function pessoaDaConversa(ctx) {
  if (!ctx.pessoaId) {
    throw new ErroDeFerramenta(CODIGOS_DA_FERRAMENTA.FALHA_NA_EXECUCAO);
  }

  return ctx.pessoaId;
}

/**
 * Gancho (S2-A09): para o bot na conversa quando a pessoa da equipe aprova mover o card para uma
 * etapa que "para o bot ao entrar". O atendimento liga a implementação ao subir
 * (`gatilhos-de-etapa/registro.js#ligarGanchoDasEtapas`: transbordo com o gatilho `etapa` nas
 * conversas abertas da pessoa); sem ela (processo que não ligou), o padrão não faz nada.
 *
 * @typedef {{ tenantId: string, conversaId: string, usuarioId: string, etapa?: string | null }} PedidoDePausa
 * @type {(pedido: PedidoDePausa) => Promise<boolean>}
 */
let pausarBotDaConversa = async () => false;

/** @param {typeof pausarBotDaConversa} gancho */
export function definirGanchoDePausarOBot(gancho) {
  pausarBotDaConversa = gancho;
}

/** @param {PedidoDePausa} pedido */
export function pausarOBotAoEntrarNaEtapa(pedido) {
  return pausarBotDaConversa(pedido);
}

/**
 * S3-A02: o negócio a que a reserva do bot fica vinculada: o único em aberto da pessoa. Com
 * nenhum ou vários, `null` (nunca adivinha). Falha também é `null`: o vínculo é só para consulta
 * e não pode impedir o agendamento.
 *
 * @param {string} tenantId
 * @param {string} pessoaId
 * @returns {Promise<string | null>}
 */
export async function oportunidadeDoAgendamento(tenantId, pessoaId) {
  try {
    return await apiDoCrm().oportunidadeAbertaUnicaDaPessoa(tenantId, pessoaId);
  } catch {
    return null;
  }
}
