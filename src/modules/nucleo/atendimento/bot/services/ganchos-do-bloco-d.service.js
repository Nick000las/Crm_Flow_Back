/**
 * @file Pontos de chamada do orquestrador (S1-C01) para o Bloco D: transbordo (S1-D04) e
 * rascunho do modo sombra (S1-D01). Hoje só registram no log e avisam o inbox; o Bloco D troca
 * o corpo destas funções sem mudar quem chama.
 * @layer service
 */
import { TIPOS_DE_AVISO } from '#modules/nucleo/atendimento/inbox/tempo-real.publico.js';
import { avisarSemFalhar } from '#modules/nucleo/atendimento/services/avisar-conversa.service.js';

const PREFIXO_DO_LOG = '[atendimento]';

/**
 * A rodada decidiu transbordar (decisão do modelo, resposta inválida ou IA indisponível). A
 * decisão já está gravada em `rodadas_bot` e, a partir dela, o bot fica calado na conversa
 * até o Bloco D devolver ao bot (S1-D07). S1-D04 põe aqui o motivo na conversa, o resumo
 * (S1-D05) e a mensagem ao cliente (S1-D06). Nunca lança.
 *
 * @param {{ tenantId: string, conversaId: string, rodadaId: string, motivo: string }} pedido
 * @returns {Promise<void>}
 */
export async function pedirTransbordo({ tenantId, conversaId, rodadaId, motivo }) {
  console.info(
    `${PREFIXO_DO_LOG} bot transbordou: rodada ${rodadaId}, conversa ${conversaId} (tenant ${tenantId}): ${motivo}`,
  );

  await avisarSemFalhar(tenantId, conversaId, TIPOS_DE_AVISO.TRANSBORDO);
}

/**
 * Modo `shadow`: a resposta do bot ficou gravada na rodada (`rodadas_bot.resposta`) e não
 * saiu. S1-D01 cria aqui o rascunho pendente (aprovar, editar, assumir) e avisa o inbox com
 * `rascunhoId` (C12). Nunca lança.
 *
 * @param {{ tenantId: string, conversaId: string, rodadaId: string }} pedido
 * @returns {Promise<void>}
 */
export async function guardarRascunho({ tenantId, conversaId, rodadaId }) {
  console.info(
    `${PREFIXO_DO_LOG} bot redigiu (modo sombra): rodada ${rodadaId}, conversa ${conversaId} (tenant ${tenantId})`,
  );
}
