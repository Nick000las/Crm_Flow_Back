/**
 * @file Funções puras dos gatilhos de transbordo (S1-D04): normaliza o texto do cliente, procura
 * palavra de risco, pedido de humano e assunto do dono (nessa ordem) e diz o gatilho de um motivo.
 */
import { GATILHOS_DE_TRANSBORDO, MOTIVOS_DE_TRANSBORDO } from './constants.js';

/**
 * @typedef {{ pedidoHumano: readonly string[], palavrasDeRisco: readonly string[],
 *   assuntosParaHumano: readonly string[] }} ListasDoTransbordo
 * @typedef {{ gatilho: string, motivo: string, termo: string }} GatilhoEncontrado
 */

const MARCAS_DE_ACENTO = /[̀-ͯ]/gu;
const FORA_DE_PALAVRA = /[^\p{L}\p{N}]+/gu;

/**
 * Minúsculas, sem acento, só letras e números separados por um espaço. A mesma regra vale para o
 * texto e para os termos configurados.
 *
 * @param {unknown} texto
 * @returns {string}
 */
export function normalizarTermo(texto) {
  if (typeof texto !== 'string') {
    return '';
  }

  return texto
    .normalize('NFD')
    .replace(MARCAS_DE_ACENTO, '')
    .toLowerCase()
    .replace(FORA_DE_PALAVRA, ' ')
    .trim();
}

/**
 * O primeiro termo da lista que aparece no texto como palavra ou frase inteira ("processo" não
 * casa "processamento").
 *
 * @param {string} textoNormalizado  já com `normalizarTermo`
 * @param {readonly string[]} termos
 * @returns {string | null}  o termo como configurado
 */
function termoQueCasa(textoNormalizado, termos) {
  const comBordas = ` ${textoNormalizado} `;

  for (const termo of termos) {
    const normalizado = normalizarTermo(termo);

    if (normalizado && comBordas.includes(` ${normalizado} `)) {
      return termo;
    }
  }

  return null;
}

/**
 * O gatilho que a mensagem do cliente dispara, ou `null`. Risco vem antes do pedido de humano
 * (o motivo mais grave fica gravado), e o pedido antes do assunto do dono.
 *
 * @param {string | null | undefined} texto
 * @param {ListasDoTransbordo} listas
 * @returns {GatilhoEncontrado | null}
 */
export function detectarGatilho(texto, listas) {
  const normalizado = normalizarTermo(texto);

  if (!normalizado) {
    return null;
  }

  const ordem = [
    [
      GATILHOS_DE_TRANSBORDO.PALAVRA_DE_RISCO,
      MOTIVOS_DE_TRANSBORDO.PALAVRA_DE_RISCO,
      listas.palavrasDeRisco,
    ],
    [
      GATILHOS_DE_TRANSBORDO.PEDIDO_DO_CLIENTE,
      MOTIVOS_DE_TRANSBORDO.PEDIDO_DO_CLIENTE,
      listas.pedidoHumano,
    ],
    [
      GATILHOS_DE_TRANSBORDO.REGRA,
      MOTIVOS_DE_TRANSBORDO.ASSUNTO_DO_DONO,
      listas.assuntosParaHumano,
    ],
  ];

  for (const [gatilho, motivo, termos] of ordem) {
    const termo = termoQueCasa(normalizado, termos ?? []);

    if (termo) {
      return { gatilho, motivo, termo };
    }
  }

  return null;
}

/**
 * O gatilho de um motivo de transbordo. Os motivos da rodada do bot (decisão do modelo, resposta
 * inválida, IA indisponível) são regra do bot.
 *
 * @param {string} motivo
 * @returns {string}
 */
export function gatilhoDoMotivo(motivo) {
  if (motivo === MOTIVOS_DE_TRANSBORDO.PEDIDO_DO_CLIENTE) {
    return GATILHOS_DE_TRANSBORDO.PEDIDO_DO_CLIENTE;
  }

  if (motivo === MOTIVOS_DE_TRANSBORDO.PALAVRA_DE_RISCO) {
    return GATILHOS_DE_TRANSBORDO.PALAVRA_DE_RISCO;
  }

  return GATILHOS_DE_TRANSBORDO.REGRA;
}

/**
 * Junta o padrão com o que o dono acrescentou, sem repetir (pela forma normalizada).
 *
 * @param {readonly string[]} padrao
 * @param {readonly string[]} extras
 * @returns {string[]}
 */
export function juntarTermos(padrao, extras) {
  const vistos = new Set();
  const lista = [];

  for (const termo of [...padrao, ...extras]) {
    const chave = normalizarTermo(termo);

    if (chave && !vistos.has(chave)) {
      vistos.add(chave);
      lista.push(termo);
    }
  }

  return lista;
}
