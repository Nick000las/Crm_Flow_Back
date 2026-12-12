/**
 * @file A busca na base de conhecimento dentro da rodada do bot (S2-C03): a última mensagem do
 * cliente vira consulta, os trechos viram o bloco do prompt e a auditoria guarda QUAIS trechos
 * foram usados (ids e pontuação, nunca o texto). Nunca derruba a rodada.
 */
import { MODOS_DA_BUSCA, PREFIXO_DO_LOG } from './constants.js';
import { blocoDoConhecimento } from './prompt.js';
import { buscarConhecimento } from './services/busca-hibrida.service.js';

/**
 * @typedef {{
 *   modo: string, motivo: string | null, tokens: number,
 *   trechos: { documentoId: string, trechoId: string, pontuacao: number,
 *     similaridade: number | null, posicaoNoVetor: number | null,
 *     posicaoNoTexto: number | null, pareceTabelaDePreco: boolean }[],
 * }} FontesDoConhecimento
 *   Vai para `rodadas_bot.fontes.conhecimento` (S1-D09): o S2-C04 mostra a fonte ao atendente e
 *   o S2-C06 agrupa as perguntas sem trecho. Só ids, números e códigos.
 * @typedef {{ bloco: string | null, fontes: FontesDoConhecimento | null }} ConhecimentoDaRodada
 */

/** Sem busca: o prompt e a auditoria saem como antes do S2-C03. */
const NADA = Object.freeze({ bloco: null, fontes: null });

/** @param {unknown} erro */
function codigoDoErro(erro) {
  const { name, code, codigo } = /** @type {{ name?: string, code?: string, codigo?: string }} */ (
    erro ?? {}
  );

  return [name, codigo ?? code].filter(Boolean).join('/') || 'erro';
}

/**
 * O bloco do prompt e as fontes da auditoria para a pergunta da rodada. Busca pulada (pergunta
 * trivial, tenant sem documento ativo): `{ bloco: null, fontes: null }`, e a rodada fica idêntica
 * à de antes. Erro (banco fora, tenant inválido): o mesmo, com aviso no log.
 *
 * Com `comTrechos` (a precedência do S2-AJ08 no orquestrador), devolve também `trechos`: os
 * trechos COM o texto, só para comparar com as fontes superiores em memória; nunca vão para a
 * auditoria.
 *
 * @param {{ tenantId: string, texto: string | null | undefined,
 *   buscar?: typeof buscarConhecimento, comTrechos?: boolean }} pedido  `buscar`: injetável nos
 *   testes
 * @returns {Promise<ConhecimentoDaRodada & { trechos?: import('./services/busca-hibrida.service.js').TrechoDoConhecimento[] }>}
 */
export async function conhecimentoDaRodada({
  tenantId,
  texto,
  buscar = buscarConhecimento,
  comTrechos = false,
}) {
  try {
    const resultado = await buscar(tenantId, texto);

    if (resultado.modo === MODOS_DA_BUSCA.PULADA) {
      return NADA;
    }

    return {
      ...(comTrechos ? { trechos: resultado.trechos } : {}),
      bloco: blocoDoConhecimento(resultado.trechos),
      fontes: {
        modo: resultado.modo,
        motivo: resultado.motivo,
        tokens: resultado.tokens,
        trechos: resultado.trechos.map((trecho) => ({
          documentoId: trecho.documentoId,
          trechoId: trecho.trechoId,
          pontuacao: trecho.pontuacao,
          similaridade: trecho.similaridade,
          posicaoNoVetor: trecho.posicaoNoVetor,
          posicaoNoTexto: trecho.posicaoNoTexto,
          pareceTabelaDePreco: trecho.pareceTabelaDePreco,
        })),
      },
    };
  } catch (erro) {
    console.warn(
      `${PREFIXO_DO_LOG} busca falhou, rodada segue sem a base (tenant ${tenantId}): ${codigoDoErro(erro)}`,
    );

    return NADA;
  }
}
