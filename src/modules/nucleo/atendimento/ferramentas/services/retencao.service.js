/**
 * @file Roteiro de retenção no cancelamento (S3-F05, VEN-12): no primeiro pedido para cancelar uma
 * reserva, o bot oferece remarcar; se o cliente recusa ou insiste, o cancelamento segue. É a trava
 * que o executor chama ANTES de o pedido virar sugestão de aprovação.
 * @layer service
 */
import { listarOfertas, registrarOferta } from '../adapters/ofertas-de-retencao.repository.js';
import { apiDaAgenda } from '../agenda/api-da-agenda.js';
import { NOMES_DAS_FERRAMENTAS_DA_AGENDA as N } from '../agenda/constants.js';
import { reservaNoHorario, reservasDaPessoa } from '../agenda/reservas-da-conversa.js';
import { AUTONOMIAS, CODIGOS_DA_FERRAMENTA, PREFIXO_DO_LOG } from '../constants.js';
import { codigoDoErroDeFerramenta, ErroDeFerramenta } from '../erros.js';

/**
 * Regras:
 *
 * - Uma oferta por conversa e reserva (índice único da 0220). A mesma rodada repetida continua
 *   sendo o primeiro pedido; qualquer rodada seguinte passa.
 * - O cliente nunca fica barrado: sem pessoa, reserva não achada, erro na leitura ou na gravação,
 *   ou o modelo dizendo que já ofereceu (`jaOfereciRemarcar`), o cancelamento segue.
 * - Sem `remarcar_agendamento` para oferecer (não liberada, em "Bloqueado" ou fora da rotina), não
 *   há roteiro.
 * - Simulador: a mesma resposta, sem gravar. Modo observação: sem roteiro (nada chega ao cliente).
 */

const SEM_USO = Object.freeze([AUTONOMIAS.DESLIGADO, AUTONOMIAS.BLOQUEADO]);

/** @param {Map<string, string>} autonomias  @param {string} nome */
const emUso = (autonomias, nome) =>
  !SEM_USO.includes(/** @type {any} */ (autonomias.get(nome) ?? AUTONOMIAS.DESLIGADO));

/**
 * O tenant tem o roteiro? Só com cancelar e remarcar liberados. Função pura.
 *
 * @param {Map<string, string>} autonomias
 */
export function haRoteiroDeRetencao(autonomias) {
  return emUso(autonomias, N.CANCELAR) && emUso(autonomias, N.REMARCAR);
}

/**
 * Este pedido é o primeiro (a oferta é desta rodada)? Grava a oferta, menos no simulador.
 *
 * @param {{ tenantId: string, conversaId: string, reservaId: string, rodadaId: string | null,
 *   gravar: boolean }} pedido
 */
async function primeiroPedido({ tenantId, conversaId, reservaId, rodadaId, gravar }) {
  if (!gravar) {
    return (await listarOfertas(tenantId, { conversaId, reservaIds: [reservaId] })).length === 0;
  }

  const oferta = await registrarOferta(tenantId, { conversaId, reservaId, rodadaId });

  return oferta.nova || (rodadaId !== null && oferta.rodadaId === rodadaId);
}

/**
 * Lança `retencao_oferecida` no primeiro pedido de cancelamento da reserva nesta conversa. Para
 * qualquer outra ferramenta, nada a conferir, nem consulta o banco.
 *
 * @param {{
 *   tenantId: string, conversa: { id: string, pessoaId: string | null }, rodadaId: string | null,
 *   ferramenta: { nome: string }, entrada: Record<string, unknown>,
 *   autonomias: Map<string, string>, oferecidas: readonly string[], gravar: boolean,
 * }} pedido  `oferecidas`: as ferramentas que o modelo recebeu nesta rodada
 */
export async function conferirRetencaoDoPedido({
  tenantId,
  conversa,
  rodadaId,
  ferramenta,
  entrada,
  autonomias,
  oferecidas,
  gravar,
}) {
  if (
    ferramenta.nome !== N.CANCELAR ||
    !conversa.pessoaId ||
    !oferecidas.includes(N.REMARCAR) ||
    !haRoteiroDeRetencao(autonomias)
  ) {
    return;
  }

  const e = /** @type {{ inicio: string, profissional?: string, jaOfereciRemarcar?: boolean }} */ (
    entrada
  );
  let primeiro = false;

  try {
    const reserva = reservaNoHorario(
      await reservasDaPessoa(apiDaAgenda(), { tenantId, pessoaId: conversa.pessoaId }),
      e,
    );

    primeiro =
      reserva !== null &&
      (await primeiroPedido({
        tenantId,
        conversaId: conversa.id,
        reservaId: reserva.id,
        rodadaId,
        gravar,
      }));
  } catch (erro) {
    console.warn(
      `${PREFIXO_DO_LOG} roteiro de retenção pulado: conversa ${conversa.id} (tenant ${tenantId}): ${codigoDoErroDeFerramenta(erro)}`,
    );
  }

  if (primeiro && e.jaOfereciRemarcar !== true) {
    throw new ErroDeFerramenta(CODIGOS_DA_FERRAMENTA.RETENCAO_OFERECIDA);
  }
}
