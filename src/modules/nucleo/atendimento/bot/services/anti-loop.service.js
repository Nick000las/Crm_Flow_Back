/**
 * @file Limite anti-loop do bot (S1-C11, SEG-15): antes de chamar a IA, confere se a conversa
 * entrou em loop (respostas demais na janela, eco ou repetição); se sim, grava a pausa (0086)
 * e devolve o motivo para a rodada transbordar e chamar um humano.
 * @layer service
 */
import {
  conversaTemPausaAtiva,
  encerrarPausa,
  inserirPausa,
  lerSinaisDeLoop,
} from '../adapters/protecao.repository.js';
import { LIMITES_DO_LOOP } from '../protecao/constants.js';
import { detectarLoop } from '../protecao/loop.js';

const PREFIXO_DO_LOG = '[atendimento]';

/**
 * A conversa está com o bot pausado pelo anti-loop (até o Bloco D devolver ao bot)?
 *
 * @param {string} tenantId
 * @param {string} conversaId
 * @returns {Promise<boolean>}
 */
export function botPausadoNaConversa(tenantId, conversaId) {
  return conversaTemPausaAtiva(tenantId, conversaId);
}

/**
 * Confere o loop e, se houver, pausa o bot na conversa. Falha do banco lança (a rodada é
 * solta e o job repete), nunca deixa o bot seguir sem conferir.
 *
 * @param {{ tenantId: string, conversaId: string, mensagemId: string, texto: string | null }} pedido
 * @returns {Promise<string | null>}  o motivo (`MOTIVOS_DO_LOOP`) ou `null`
 */
export async function conferirLoop({ tenantId, conversaId, mensagemId, texto }) {
  const sinais = await lerSinaisDeLoop(tenantId, {
    conversaId,
    janelaCurtaSegundos: LIMITES_DO_LOOP.JANELA_CURTA_SEGUNDOS,
    janelaLongaSegundos: LIMITES_DO_LOOP.JANELA_LONGA_SEGUNDOS,
    respostasComparadas: LIMITES_DO_LOOP.RESPOSTAS_COMPARADAS,
    entradasComparadas: LIMITES_DO_LOOP.ENTRADAS_COMPARADAS,
  });

  const motivo = detectarLoop({ textoAtual: texto, ...sinais });

  if (!motivo) {
    return null;
  }

  await inserirPausa(tenantId, { conversaId, mensagemId, motivo });

  console.warn(
    `${PREFIXO_DO_LOG} bot pausado por loop: conversa ${conversaId} (tenant ${tenantId}): ${motivo}`,
  );

  return motivo;
}

/**
 * Encerra a pausa do anti-loop. Para o Bloco D (S1-D07) chamar ao devolver a conversa ao bot.
 *
 * @param {{ tenantId: string, conversaId: string, usuarioId?: string | null }} pedido
 * @returns {Promise<boolean>}  se havia pausa ativa
 */
export function retomarBotPausadoPorLoop({ tenantId, conversaId, usuarioId = null }) {
  return encerrarPausa(tenantId, { conversaId, usuarioId });
}
