/**
 * @file Regras puras da pesquisa de satisfação (S2-F04): reconhecer a nota na mensagem do cliente,
 * a situação mostrada (a aberta vencida vira "expirada") e o resumo do período.
 */
import {
  LIMITES_DA_PESQUISA,
  PRAZOS_DA_PESQUISA,
  SITUACAO_EXPIRADA,
  SITUACOES_DA_PESQUISA,
} from './constants.js';

/** Tamanho máximo do texto que pode ser uma nota ("Nota: 4." cabe com folga). */
const TAMANHO_MAXIMO_DA_NOTA = 12;

/**
 * Só a nota: um dígito de 1 a 5, com "nota" antes (opcional), e um ponto ou exclamação no fim. O
 * dígito emoji (4️⃣) também vale. Qualquer outra coisa ("4 estrelas", "nota 4, mas demorou", "45")
 * NÃO é nota: segue para o atendimento, para não engolir mensagem real do cliente.
 */
const NOTA = /^(?:nota\s*:?\s*)?([1-5])(?:️?⃣)?\s*[.!]?$/u;

/**
 * A nota da mensagem, ou `null` se a mensagem não é só a nota.
 *
 * @param {unknown} texto
 * @returns {number | null}
 */
export function notaDaMensagem(texto) {
  if (typeof texto !== 'string' || texto.length > TAMANHO_MAXIMO_DA_NOTA) {
    return null;
  }

  const casou = NOTA.exec(texto.trim().toLowerCase());

  if (!casou) {
    return null;
  }

  const nota = Number(casou[1]);

  return nota >= LIMITES_DA_PESQUISA.NOTA_MINIMA && nota <= LIMITES_DA_PESQUISA.NOTA_MAXIMA
    ? nota
    : null;
}

/**
 * A situação para a tela: a aberta cujo prazo de resposta passou é "expirada".
 *
 * @param {{ situacao: string, enviadaEm: Date | string | null }} pesquisa
 * @param {Date} [agora]
 */
export function situacaoVisivel({ situacao, enviadaEm }, agora = new Date()) {
  if (situacao !== SITUACOES_DA_PESQUISA.ABERTA || !enviadaEm) {
    return situacao;
  }

  const vence = new Date(enviadaEm).getTime() + PRAZOS_DA_PESQUISA.RESPOSTA_MS;

  return vence <= agora.getTime() ? SITUACAO_EXPIRADA : situacao;
}

/** Casas da média (uma). */
const CASAS_DA_MEDIA = 10;
const PERCENTUAL = 100;

/**
 * O resumo do período a partir das contagens por nota.
 *
 * @param {{ enviadas: number, porNota: Record<string, number> }} contagens
 */
export function resumoDoPeriodo({ enviadas, porNota }) {
  const distribuicao = {};
  let respondidas = 0;
  let soma = 0;

  for (
    let nota = LIMITES_DA_PESQUISA.NOTA_MINIMA;
    nota <= LIMITES_DA_PESQUISA.NOTA_MAXIMA;
    nota += 1
  ) {
    const quantas = Number(porNota[String(nota)] ?? 0);

    distribuicao[nota] = quantas;
    respondidas += quantas;
    soma += quantas * nota;
  }

  return {
    enviadas,
    respondidas,
    media:
      respondidas > 0 ? Math.round((soma / respondidas) * CASAS_DA_MEDIA) / CASAS_DA_MEDIA : null,
    taxaDeResposta: enviadas > 0 ? Math.round((respondidas / enviadas) * PERCENTUAL) : null,
    distribuicao,
  };
}
