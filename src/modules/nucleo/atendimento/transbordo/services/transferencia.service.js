/**
 * @file Transferência para a equipe pela ferramenta `transferir_para_equipe` (S2-AJ03 b): grava o
 * transbordo (estado e motivo na conversa, histórico e o `conversa.transbordo` do C1, pelo mesmo
 * repositório do S1-D04) apontando para a rodada da chamada, e lê o resumo do bot que acompanha o
 * transbordo em vigor, para o atendente.
 * @layer service
 */
import { TIPOS_DE_AVISO } from '#modules/nucleo/atendimento/inbox/tempo-real.publico.js';
import { rotearAposTransbordo } from '#modules/nucleo/atendimento/roteamento/roteamento.publico.js';
import { avisarSemFalhar } from '#modules/nucleo/atendimento/services/avisar-conversa.service.js';

import { marcarAguardandoHumano } from '../adapters/transbordo.repository.js';
import {
  lerRodadaDaChamada,
  lerTransferenciaExecutada,
} from '../adapters/transferencia.repository.js';
import { FERRAMENTA_DE_TRANSFERENCIA, ROTULOS_DA_TRANSFERENCIA } from '../constants.js';
import { gatilhoDoMotivo } from '../gatilhos.js';

const PREFIXO_DO_LOG = '[atendimento]';

/**
 * A conversa passa a aguardar humano com o motivo da transferência. Já aguardando (o mesmo
 * transbordo da rodada, ou outro antes): nada muda e o primeiro motivo fica (`false`); a
 * ferramenta é idempotente. Erro de banco lança (a chamada fica `falhou` na auditoria do C13).
 *
 * @param {{ tenantId: string, conversaId: string, chamadaId: string, motivo: string }} pedido
 * @returns {Promise<boolean>} se a conversa passou a aguardar humano agora
 */
export async function transferirParaEquipe({ tenantId, conversaId, chamadaId, motivo }) {
  const rodadaId = await lerRodadaDaChamada(tenantId, chamadaId);
  const gatilho = gatilhoDoMotivo(motivo);
  const mudou = await marcarAguardandoHumano(tenantId, {
    conversaId,
    rodadaId,
    gatilho,
    motivo,
    termo: null,
  });

  console.info(
    `${PREFIXO_DO_LOG} transferência para a equipe: conversa ${conversaId} (tenant ${tenantId}), chamada ${chamadaId}: ${gatilho}/${motivo}${mudou ? '' : ' (já aguardava)'}`,
  );

  if (mudou) {
    await avisarSemFalhar(tenantId, conversaId, TIPOS_DE_AVISO.TRANSBORDO);
    // S3-C02: com o roteamento ligado, a conversa vai para o responsável ou para a fila.
    await rotearAposTransbordo({ tenantId, conversaId });
  }

  return mudou;
}

/** @param {unknown} valor */
const texto = (valor) => (typeof valor === 'string' && valor.trim() ? valor.trim() : null);

/**
 * O que o bot deixou ao transferir, para o resumo do transbordo em vigor (S1-D05): o resumo com
 * as palavras do bot, o motivo (código e rótulo), a etapa pedida e o que aconteceu com ela.
 * `null` se o transbordo não veio da ferramenta (ou o titular foi anonimizado: a entrada some).
 *
 * @param {string} tenantId
 * @param {string} conversaId
 * @returns {Promise<{ resumo: string, motivo: string | null, rotuloDoMotivo: string | null,
 *   etapaDestino: string | null, etapa: string | null, em: string } | null>}
 */
export async function transferenciaDoTransbordo(tenantId, conversaId) {
  const linha = await lerTransferenciaExecutada(tenantId, {
    conversaId,
    ferramenta: FERRAMENTA_DE_TRANSFERENCIA,
  });
  const resumo = texto(linha?.entrada?.resumo);

  if (!linha || !resumo) {
    return null;
  }

  const motivo = texto(linha.entrada?.motivo);
  const situacaoDaEtapa = /** @type {{ situacao?: unknown } | undefined} */ (linha.saida?.etapa)
    ?.situacao;

  return {
    resumo,
    motivo,
    rotuloDoMotivo: motivo ? (ROTULOS_DA_TRANSFERENCIA[motivo] ?? null) : null,
    etapaDestino: texto(linha.entrada?.etapaDestino),
    etapa: texto(situacaoDaEtapa),
    em: new Date(linha.executadaEm).toISOString(),
  };
}
