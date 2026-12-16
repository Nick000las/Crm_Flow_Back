/**
 * @file Irritação do cliente vira transbordo (S2-G09, ENT-09): função pura e conservadora que
 * pontua a mensagem (frase forte, impaciência, palavrão, ênfase, contexto positivo) e, passando
 * do limite, monta a decisão de transbordo da rodada com os sinais para a auditoria (códigos,
 * nunca o texto do cliente).
 */
import { normalizarTermo } from '#modules/nucleo/atendimento/transbordo/gatilhos.js';

import { DECISOES_DO_BOT } from '../constants.js';
import { IRRITACAO, MOTIVO_IRRITACAO, SINAIS_DA_IRRITACAO } from './constants.js';

/**
 * @typedef {{ irritado: boolean, pontos: number, sinais: string[] }} LeituraDaIrritacao
 */

/**
 * O termo casa no texto normalizado? `*` no fim = começo de palavra; sem, palavra ou frase
 * inteira. Devolve a posição (índice da palavra no texto) ou -1.
 *
 * @param {string[]} palavras  o texto normalizado, em palavras
 * @param {string} termo
 */
function posicaoDoTermo(palavras, termo) {
  const prefixo = termo.endsWith('*');
  const partes = normalizarTermo(prefixo ? termo.slice(0, -1) : termo).split(' ');

  for (let i = 0; i + partes.length <= palavras.length; i += 1) {
    const casou = partes.every((parte, j) => {
      const palavra = palavras[i + j];
      const ultima = j === partes.length - 1;

      return prefixo && ultima ? palavra.startsWith(parte) : palavra === parte;
    });

    if (casou) {
      return i;
    }
  }

  return -1;
}

/** @param {string[]} palavras @param {readonly string[]} termos */
const algumCasa = (palavras, termos) =>
  termos.some((termo) => posicaoDoTermo(palavras, termo) >= 0);

/**
 * Palavra positiva que não vem logo depois de uma negação ("não gostei" não é positivo).
 *
 * @param {string[]} palavras
 */
function contextoPositivo(palavras) {
  return IRRITACAO.POSITIVAS.some((termo) => {
    const prefixo = termo.endsWith('*');
    const base = normalizarTermo(prefixo ? termo.slice(0, -1) : termo);

    return palavras.some(
      (palavra, i) =>
        (prefixo ? palavra.startsWith(base) : palavra === base) &&
        !IRRITACAO.NEGACOES.includes(palavras[i - 1] ?? ''),
    );
  });
}

/**
 * Grito (quase tudo em maiúsculas, com letras suficientes) ou "!!!"/"???".
 *
 * @param {string} texto  o original
 */
function temEnfase(texto) {
  if (IRRITACAO.PONTUACAO_REPETIDA.test(texto)) {
    return true;
  }

  const letras = texto.match(/\p{L}/gu) ?? [];
  const maiusculas = letras.filter(
    (letra) => letra === letra.toUpperCase() && letra !== letra.toLowerCase(),
  );

  return (
    letras.length >= IRRITACAO.MIN_LETRAS_DO_GRITO &&
    maiusculas.length / letras.length >= IRRITACAO.PROPORCAO_DO_GRITO
  );
}

/**
 * Lê a irritação da mensagem do cliente. Regras (todas conservadoras):
 *
 * - Frase forte de reclamação ("que absurdo", "falta de respeito"): 2 pontos, transborda.
 * - Sinais fracos, 1 ponto cada: palavrão (um ponto só, por mais que se repita), ênfase (grito
 *   ou "!!!", um ponto só) e frase de impaciência ("já falei"; duas frases DIFERENTES valem 2).
 *   Precisa de dois pontos para transbordar.
 * - Contexto positivo ("adorei", "obrigado", sem negação antes): os sinais fracos não contam e a
 *   frase forte vale 1 (precisa de duas). Palavrão com elogio nunca transborda.
 *
 * @param {string | null | undefined} texto
 * @returns {LeituraDaIrritacao}
 */
export function lerIrritacao(texto) {
  const normalizado = normalizarTermo(texto);

  if (!normalizado || typeof texto !== 'string') {
    return { irritado: false, pontos: 0, sinais: [] };
  }

  const palavras = normalizado.split(' ');
  const positivo = contextoPositivo(palavras);
  const fortes = IRRITACAO.FRASES_FORTES.filter((frase) => posicaoDoTermo(palavras, frase) >= 0);
  /** @type {string[]} */
  const sinais = [];
  let pontos = 0;

  if (fortes.length > 0) {
    sinais.push(SINAIS_DA_IRRITACAO.FRASE_FORTE);

    pontos += positivo
      ? Math.min(fortes.length, IRRITACAO.PONTOS_PARA_TRANSBORDAR) *
        IRRITACAO.PONTOS_FORTE_EM_CONTEXTO_POSITIVO
      : IRRITACAO.PONTOS_FORTE;
  }

  if (positivo) {
    sinais.push(SINAIS_DA_IRRITACAO.CONTEXTO_POSITIVO);
  } else {
    const impaciencia = IRRITACAO.FRASES_FRACAS.filter(
      (frase) => posicaoDoTermo(palavras, frase) >= 0,
    ).length;
    const fracos = [
      [SINAIS_DA_IRRITACAO.FRASE_FRACA, Math.min(impaciencia, IRRITACAO.MAX_PONTOS_DE_IMPACIENCIA)],
      [SINAIS_DA_IRRITACAO.PALAVRAO, algumCasa(palavras, IRRITACAO.PALAVROES) ? 1 : 0],
      [SINAIS_DA_IRRITACAO.ENFASE, temEnfase(texto) ? 1 : 0],
    ];

    for (const [sinal, vezes] of fracos) {
      if (vezes) {
        sinais.push(/** @type {string} */ (sinal));
        pontos += /** @type {number} */ (vezes) * IRRITACAO.PONTOS_FRACO;
      }
    }
  }

  return { irritado: pontos >= IRRITACAO.PONTOS_PARA_TRANSBORDAR, pontos, sinais };
}

/**
 * A decisão de transbordo por irritação, antes da IA (custo zero), ou `null`. Desligada no tenant
 * (`ligado: false`, o padrão), nunca transborda. Sem `termo` no transbordo (nada do
 * cliente nem código cru na tela); a auditoria guarda os sinais e os pontos em `fontes.irritacao`.
 *
 * @param {{ ligado: boolean, texto: string | null }} pedido
 */
export function transbordoPorIrritacao({ ligado, texto }) {
  if (!ligado) {
    return null;
  }

  const leitura = lerIrritacao(texto);

  if (!leitura.irritado) {
    return null;
  }

  return {
    decisao: DECISOES_DO_BOT.TRANSBORDAR,
    motivo: MOTIVO_IRRITACAO,
    // Sem termo: o que pesou fica em `fontes.irritacao` (códigos); a tela mostra só o motivo.
    termo: null,
    resposta: null,
    contextoVersao: null,
    modelo: null,
    custoCentavos: null,
    fontes: { irritacao: { pontos: leitura.pontos, sinais: leitura.sinais } },
  };
}
