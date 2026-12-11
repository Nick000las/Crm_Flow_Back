/**
 * @file SERVICE: o outbox `crm_event` como fonte única do tempo real (M5).
 */
import {
  confirmarLote,
  consumidorRegistrado,
  registrarConsumidor,
  reservarLote,
} from '#core/eventos/eventos.js';

import { buscarOportunidadesParaEventos } from '../adapters/crm-outbox.repository.js';
import { DESPACHO_DE_EVENTOS, MODULO_CRM } from '../constants.js';

/**
 * SERVICE: o outbox `crm_event` como fonte única do tempo real (M5). Como o
 * evento nasce na transação de quem mudou o dado, ficha, massa, importação no
 * worker e auto-criação chegam pelo mesmo caminho.
 *
 * Desde o B1, lê pelo cursor do consumidor `quadro` (`#core/eventos`): a
 * reserva por tenant e a posição são do core. `ids` traz o token do lote de
 * cada tenant repetido uma vez por evento lido: assim `ids.length` é o número
 * de eventos, e o motor do Kanban segue pedindo lotes enquanto vier lote
 * cheio. `confirmarEventos` confirma cada token uma vez. O motor não muda:
 * emite e depois confirma.
 *
 * Mudança na pessoa vira uma mudança em cada card dela: é ela que dá nome ao card.
 * Evento de outra entidade (ex.: link de formulário) é confirmado sem aviso.
 * Sem usuário: quem decide o que cada um vê é a releitura pela API.
 */

/** `EventoCRM.entidade.tipo` (contrato C1) que mexe em card. */
const ENTIDADE_DEAL = 'deal';
const ENTIDADE_PESSOA = 'pessoa';
const MS_POR_SEGUNDO = 1000;

/**
 * Registra o consumidor `quadro` no processo, uma vez só (o servidor HTTP
 * pode montar mais de um app, como nos testes). `retemEventos: false`: a
 * limpeza não espera por ele, porque aviso velho não vale nada. A gravação no
 * banco é feita pelo core na primeira leitura.
 */
export function registrarConsumidorDoQuadro() {
  if (consumidorRegistrado(DESPACHO_DE_EVENTOS.CONSUMIDOR)) {
    return;
  }

  registrarConsumidor({
    nome: DESPACHO_DE_EVENTOS.CONSUMIDOR,
    fonte: MODULO_CRM,
    tipos: [...DESPACHO_DE_EVENTOS.TIPOS],
    retemEventos: false,
  });
}

/**
 * Quadros de um evento de negócio: o do funil atual e, se ele trocou de funil, o de antes.
 *
 * @param {{ chaves: Record<string, string> }} evento
 * @returns {string[]}
 */
function quadrosDoEvento({ chaves }) {
  const { pipelineId, pipelineAnteriorId } = chaves;

  return pipelineAnteriorId && pipelineAnteriorId !== pipelineId
    ? [pipelineId, pipelineAnteriorId]
    : [pipelineId];
}

/**
 * @param {number} limite
 * @returns {Promise<{ ids: string[], eventos: { tenantId: string, quadroRef: string, entidadeId: string }[] }>}
 */
export async function drenarEventos(limite) {
  registrarConsumidorDoQuadro();

  const lotes = await reservarLote(DESPACHO_DE_EVENTOS.CONSUMIDOR, limite);
  // O antigo é confirmado sem ser emitido: quem abre o quadro já lê o estado atual.
  const validoDesde = Date.now() - DESPACHO_DE_EVENTOS.VALIDADE_SEGUNDOS * MS_POR_SEGUNDO;
  const recentes = lotes
    .flatMap((lote) => lote.eventos)
    .filter((evento) => Date.parse(evento.criadoEm) > validoDesde);
  const dasPessoas = recentes.filter((evento) => evento.entidade.tipo === ENTIDADE_PESSOA);
  // Outras entidades (formulário, FM2) não mexem em card: são confirmadas sem aviso.
  const dosNegocios = recentes.filter((evento) => evento.entidade.tipo === ENTIDADE_DEAL);
  const cardsDasPessoas =
    dasPessoas.length > 0
      ? await buscarOportunidadesParaEventos(dasPessoas.map((evento) => evento.entidade.id))
      : [];

  return {
    ids: lotes.flatMap((lote) => Array.from({ length: lote.lidos }, () => lote.token)),
    eventos: [
      // Troca de funil (S2-015) avisa os dois quadros: o de origem relê e não acha mais o card.
      ...dosNegocios.flatMap((evento) =>
        quadrosDoEvento(evento).map((quadroRef) => ({
          tenantId: evento.tenantId,
          quadroRef,
          entidadeId: evento.entidade.id,
        })),
      ),
      ...cardsDasPessoas.map((deal) => ({
        tenantId: deal.tenant_id,
        quadroRef: deal.pipeline_id,
        entidadeId: deal.id,
      })),
    ],
  };
}

/** @param {string[]} ids  os tokens devolvidos por `drenarEventos`, repetidos por evento */
export async function confirmarEventos(ids) {
  for (const token of new Set(ids)) {
    await confirmarLote(token);
  }
}
