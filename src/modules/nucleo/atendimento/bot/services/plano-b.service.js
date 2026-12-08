/**
 * @file Plano B do bot (S1-C12, OPS-03): a IA bateu o teto ou está barrada (`semIA`) ou falhou
 * de vez. O cliente recebe uma mensagem padrão (uma vez por conversa no período, só com a
 * janela de 24 h aberta e no autopilot); o transbordo segue pelo gancho do Bloco D.
 * @layer service
 */
import { MODOS_DA_IA, TIPOS_DE_ENVIO } from '#modules/nucleo/atendimento/constants.js';
import { enviarMensagem } from '#modules/nucleo/atendimento/envio/services/envio.service.js';

import {
  confirmarAvisoSemIA,
  desfazerAvisoSemIA,
  reservarAvisoSemIA,
} from '../adapters/protecao.repository.js';
import { PLANO_B } from '../protecao/constants.js';

const PREFIXO_DO_LOG = '[atendimento]';

/**
 * A rodada pede o aviso padrão? Função pura.
 *
 * - Só para `sem_ia` e `ia_falhou` (resposta inválida, loop e decisão do modelo não).
 * - Só no `autopilot`: no `shadow` nada sai ao cliente sem aprovação humana.
 * - Só com a janela de 24 h aberta (texto livre fora dela não sai; o envio confere de novo).
 *
 * @param {{ motivo: string, modoIa: string | null, janelaExpiraEm: Date | string | null,
 *   agora: Date }} rodada
 */
export function pedeAvisoSemIA({ motivo, modoIa, janelaExpiraEm, agora }) {
  if (!PLANO_B.MOTIVOS.includes(motivo) || modoIa !== MODOS_DA_IA.AUTOPILOT) {
    return false;
  }

  const janela = janelaExpiraEm ? new Date(janelaExpiraEm) : null;

  return Boolean(janela && janela.getTime() > agora.getTime());
}

/**
 * A mensagem padrão, com o complemento (a promessa de retorno fora do horário, S1-D06).
 *
 * @param {string} [complemento]
 */
export function textoDoPlanoB(complemento) {
  return complemento ? `${PLANO_B.MENSAGEM}\n${complemento}` : PLANO_B.MENSAGEM;
}

/**
 * Envia a mensagem padrão do plano B. Antes reserva o aviso na rodada (uma vez por conversa no
 * período); envio recusado solta a reserva. Nunca lança: o transbordo vem em seguida de
 * qualquer jeito.
 *
 * @param {{
 *   tenantId: string, conversaId: string, rodadaId: string, motivo: string,
 *   modoIa: string | null, janelaExpiraEm: Date | string | null, agora: Date,
 *   complemento?: string,
 * }} pedido
 * @returns {Promise<{ avisado: boolean, mensagemId: string | null }>}
 */
export async function avisarClienteSemIA(pedido) {
  const { tenantId, conversaId, rodadaId } = pedido;
  const nada = { avisado: false, mensagemId: null };

  if (!pedeAvisoSemIA(pedido)) {
    return nada;
  }

  const texto = textoDoPlanoB(pedido.complemento);

  try {
    const reservou = await reservarAvisoSemIA(tenantId, {
      conversaId,
      rodadaId,
      texto,
      periodoSegundos: PLANO_B.PERIODO_SEGUNDOS,
    });

    if (!reservou) {
      return nada;
    }
  } catch {
    console.warn(`${PREFIXO_DO_LOG} plano B sem reserva: rodada ${rodadaId} (tenant ${tenantId})`);

    return nada;
  }

  try {
    const { mensagemId } = await enviarMensagem({
      tenantId,
      conversaId,
      mensagem: { tipo: 'texto', texto },
      tipoEnvio: TIPOS_DE_ENVIO.AUTOMACAO,
      usuarioId: null,
    });

    await confirmarAvisoSemIA(tenantId, { rodadaId, mensagemId }).catch(() => false);

    console.info(
      `${PREFIXO_DO_LOG} plano B avisou o cliente: rodada ${rodadaId} (tenant ${tenantId}): ${pedido.motivo}`,
    );

    return { avisado: true, mensagemId };
  } catch {
    console.warn(
      `${PREFIXO_DO_LOG} plano B não enviado: rodada ${rodadaId} (tenant ${tenantId}): envio_recusado`,
    );

    await desfazerAvisoSemIA(tenantId, { rodadaId }).catch(() => false);

    return nada;
  }
}
