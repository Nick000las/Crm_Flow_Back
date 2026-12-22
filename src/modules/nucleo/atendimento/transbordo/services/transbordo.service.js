/**
 * @file Transbordo para humano (S1-D04, TRA-01, TRA-02, TRA-12): detecta o gatilho na mensagem do
 * cliente (pedido de humano, palavra de risco, assunto do dono), grava o estado e o motivo na
 * conversa com o evento no histórico e avisa o inbox (C12 `transbordo`). Também lê e grava a
 * configuração do dono.
 * @layer service
 */
import { TIPOS_DE_AVISO } from '#modules/nucleo/atendimento/inbox/tempo-real.publico.js';
import { rotearAposTransbordo } from '#modules/nucleo/atendimento/roteamento/roteamento.publico.js';
import { avisarSemFalhar } from '#modules/nucleo/atendimento/services/avisar-conversa.service.js';

import {
  gravarConfigDoTransbordo,
  lerConfigDoTransbordo,
  marcarAguardandoHumano,
} from '../adapters/transbordo.repository.js';
import { PALAVRAS_DE_RISCO_PADRAO, PEDIDO_HUMANO_PADRAO } from '../constants.js';
import { detectarGatilho, gatilhoDoMotivo, juntarTermos } from '../gatilhos.js';

const PREFIXO_DO_LOG = '[atendimento]';

/**
 * As listas em vigor no tenant: o padrão (sempre) mais o que o dono acrescentou.
 *
 * @param {string} tenantId
 * @returns {Promise<import('../gatilhos.js').ListasDoTransbordo>}
 */
export async function listasDoTransbordo(tenantId) {
  const config = await lerConfigDoTransbordo(tenantId);

  return {
    pedidoHumano: juntarTermos(PEDIDO_HUMANO_PADRAO, config?.pedidoHumano ?? []),
    palavrasDeRisco: juntarTermos(PALAVRAS_DE_RISCO_PADRAO, config?.palavrasDeRisco ?? []),
    assuntosParaHumano: juntarTermos([], config?.assuntosParaHumano ?? []),
  };
}

/**
 * O gatilho que a mensagem do cliente dispara, antes de chamar a IA (custo zero e
 * determinístico); `null` se nenhum. Erro de leitura da configuração relança (a rodada repete).
 *
 * @param {string} tenantId
 * @param {string | null} texto
 * @returns {Promise<import('../gatilhos.js').GatilhoEncontrado | null>}
 */
export async function detectarTransbordo(tenantId, texto) {
  if (!texto) {
    return null;
  }

  return detectarGatilho(texto, await listasDoTransbordo(tenantId));
}

/**
 * A conversa passa a aguardar humano: estado e motivo na conversa, evento no histórico e aviso
 * `transbordo` ao inbox (só quando mudou). Nunca lança: falha vira log só com ids e códigos.
 *
 * @param {{ tenantId: string, conversaId: string, rodadaId?: string | null, motivo: string,
 *   termo?: string | null }} pedido
 * @returns {Promise<boolean>} se a conversa passou a aguardar humano agora
 */
export async function registrarTransbordo({
  tenantId,
  conversaId,
  rodadaId = null,
  motivo,
  termo = null,
}) {
  const gatilho = gatilhoDoMotivo(motivo);

  try {
    const mudou = await marcarAguardandoHumano(tenantId, {
      conversaId,
      rodadaId,
      gatilho,
      motivo,
      termo,
    });

    console.info(
      `${PREFIXO_DO_LOG} transbordo: conversa ${conversaId} (tenant ${tenantId}): ${gatilho}/${motivo}${mudou ? '' : ' (já aguardava)'}`,
    );

    if (mudou) {
      await avisarSemFalhar(tenantId, conversaId, TIPOS_DE_AVISO.TRANSBORDO);
      // S3-C02: com o roteamento ligado, a conversa vai para o responsável ou para a fila.
      await rotearAposTransbordo({ tenantId, conversaId });
    }

    return mudou;
  } catch {
    console.error(
      `${PREFIXO_DO_LOG} transbordo não gravado: conversa ${conversaId} (tenant ${tenantId}): ${motivo}`,
    );

    return false;
  }
}

/**
 * A configuração para a tela: o padrão (fixo) e o que o dono acrescentou.
 *
 * @param {string} tenantId
 */
export async function obterConfigDoTransbordo(tenantId) {
  const config = await lerConfigDoTransbordo(tenantId);

  return {
    padrao: {
      pedidoHumano: [...PEDIDO_HUMANO_PADRAO],
      palavrasDeRisco: [...PALAVRAS_DE_RISCO_PADRAO],
    },
    pedidoHumano: config?.pedidoHumano ?? [],
    palavrasDeRisco: config?.palavrasDeRisco ?? [],
    assuntosParaHumano: config?.assuntosParaHumano ?? [],
    atualizadoEm: config?.atualizadoEm ? new Date(config.atualizadoEm).toISOString() : null,
  };
}

/**
 * Grava as listas do dono (substitui as três) e devolve a configuração.
 *
 * @param {string} tenantId
 * @param {{ pedidoHumano: string[], palavrasDeRisco: string[], assuntosParaHumano: string[],
 *   usuarioId: string }} entrada
 */
export async function definirConfigDoTransbordo(tenantId, entrada) {
  await gravarConfigDoTransbordo(tenantId, entrada);

  return obterConfigDoTransbordo(tenantId);
}
