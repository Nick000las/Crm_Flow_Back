/**
 * @file Como a resposta do bot sai (S2-G09): o plano da entrega antes de gravar a rodada (citar a
 * mensagem do cliente, dividir em partes) com o que vai à auditoria, e o envio das partes seguintes
 * com o intervalo natural. As leituras e o envio vêm por portas do orquestrador (real ou teste).
 */
import { AINDA_ESTA_AI } from './constants.js';
import { dividirResposta, intervaloAntesDaParte, partesQueCabem } from './divisao.js';

const PREFIXO_DO_LOG = '[atendimento]';

/**
 * @typedef {object} PortasDaEntrega
 * @property {boolean} teste
 * @property {(tenantId: string, pedido: { conversaId: string, mensagemId: string }) =>
 *   Promise<string | null>} [idExternoParaCitar]
 * @property {(tenantId: string, conversaId: string) =>
 *   Promise<{ curta: number, longa: number, dia: number }>} [mensagensDoBot]
 *
 * @typedef {object} PlanoDaEntrega
 * @property {string[]} partes  a resposta em partes (uma = inteira)
 * @property {string | null} respondendoA  id da Meta da mensagem citada
 * @property {string | null} citandoNoTeste  só no simulador: o texto que seria citado
 * @property {Record<string, unknown> | null} fontes  o que vai a `rodadas_bot.fontes` (ids e
 *   números, nunca texto)
 */

/**
 * O plano da entrega de uma resposta que vai sair agora (autopilot, texto, sem transbordo). Cada
 * recurso só vale ligado pelo dono; qualquer falha deixa a resposta como antes (inteira, sem
 * citação).
 *
 * @param {PortasDaEntrega} portas
 * @param {{ tenantId: string, conversaId: string, resposta: string,
 *   comportamento: import('./configuracao.js').ComportamentoDoBot,
 *   citavel: { mensagemId: string | null, texto: string | null } | null }} pedido
 * @returns {Promise<PlanoDaEntrega>}
 */
export async function planejarEntrega(
  portas,
  { tenantId, conversaId, resposta, comportamento, citavel },
) {
  /** @type {Record<string, unknown>} */
  const fontes = {};
  let respondendoA = null;
  let citandoNoTeste = null;

  if (comportamento.responderCitando && citavel) {
    if (portas.teste) {
      citandoNoTeste = citavel.texto;
    } else if (citavel.mensagemId && typeof portas.idExternoParaCitar === 'function') {
      respondendoA = await portas.idExternoParaCitar(tenantId, {
        conversaId,
        mensagemId: citavel.mensagemId,
      });
    }

    if (respondendoA || citandoNoTeste) {
      fontes.citacao = { mensagemId: citavel.mensagemId };
    }
  }

  let partes = [resposta];

  if (comportamento.dividirRespostaLonga && typeof portas.mensagensDoBot === 'function') {
    const contagem = await portas.mensagensDoBot(tenantId, conversaId);

    partes = dividirResposta(resposta, { maxPartes: partesQueCabem(contagem) });

    if (partes.length > 1) {
      fontes.divisao = { partes: partes.length, tamanhos: partes.map((parte) => parte.length) };
    }
  }

  return {
    partes,
    respondendoA,
    citandoNoTeste,
    fontes: Object.keys(fontes).length > 0 ? fontes : null,
  };
}

/**
 * Manda as partes depois da primeira, cada uma depois do intervalo natural. A rodada já está
 * concluída com a primeira: uma parte recusada só para as seguintes (fica no log).
 *
 * @param {{ enviar: (pedido: any) => Promise<{ mensagemId: string | null }>,
 *   esperar?: (ms: number) => Promise<void> }} portas
 * @param {{ tenantId: string, conversaId: string, rodadaId: string, partes: string[] }} pedido
 * @returns {Promise<number>}  quantas partes seguintes saíram
 */
export async function enviarPartesSeguintes(portas, { tenantId, conversaId, rodadaId, partes }) {
  let enviadas = 0;

  for (const parte of partes.slice(1)) {
    if (typeof portas.esperar === 'function') {
      await portas.esperar(intervaloAntesDaParte(parte));
    }

    try {
      await portas.enviar({ tenantId, conversaId, texto: parte });
      enviadas += 1;
    } catch {
      console.warn(
        `${PREFIXO_DO_LOG} parte da resposta não enviada: rodada ${rodadaId} (tenant ${tenantId})`,
      );

      break;
    }
  }

  return enviadas;
}

/**
 * No simulador: o "ainda está aí?" que sairia se o cliente parasse aqui (rotina em andamento e o
 * recurso ligado); `null` se não sairia.
 *
 * @param {import('./configuracao.js').ComportamentoDoBot} comportamento
 * @param {{ situacao?: string } | null | undefined} rotina
 * @param {string} texto  o texto do dono ou o padrão
 */
export function aindaEstaAiNoTeste(comportamento, rotina, texto) {
  if (
    !comportamento.aindaEstaAi.ligado ||
    !rotina?.situacao ||
    !AINDA_ESTA_AI.ROTINA_EM_ANDAMENTO.includes(rotina.situacao)
  ) {
    return null;
  }

  return { depoisDeMinutos: comportamento.aindaEstaAi.minutos, texto };
}
