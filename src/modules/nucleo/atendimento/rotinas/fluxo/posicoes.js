/**
 * @file Posição dos nós no canvas (S3-E02): quando o fluxo vem da conversão, o servidor arruma os
 * nós em camadas pela distância do gatilho. Função pura.
 */
import { ESPACO_ENTRE_NOS, TIPOS_DE_NO } from './constants.js';

const METADE = 1 / (1 + 1);

/**
 * A camada de cada nó: quantas ligações há do gatilho até ele (o caminho mais curto). Ciclo não
 * muda a camada de quem já tem uma; nó que o gatilho não alcança vai para depois da última.
 *
 * @param {{ id: string, tipo: string }[]} nos
 * @param {{ de: string, para: string }[]} arestas
 * @returns {Map<string, number>}
 */
function camadasDosNos(nos, arestas) {
  const camadas = new Map(
    nos.filter((no) => no.tipo === TIPOS_DE_NO.GATILHO).map((no) => [no.id, 0]),
  );
  const fila = [...camadas.keys()];

  for (let atual = fila.shift(); atual !== undefined; atual = fila.shift()) {
    for (const { de, para } of arestas) {
      if (de === atual && !camadas.has(para)) {
        camadas.set(para, /** @type {number} */ (camadas.get(atual)) + 1);
        fila.push(para);
      }
    }
  }

  const ultima = Math.max(-1, ...camadas.values());

  for (const no of nos) {
    if (!camadas.has(no.id)) {
      camadas.set(no.id, ultima + 1);
    }
  }

  return camadas;
}

/**
 * Devolve os nós com `posicao` nova: uma linha por camada, centralizada em x = 0, na ordem da
 * lista. Os recebidos não mudam.
 *
 * @template {{ id: string, tipo: string }} N
 * @param {N[]} nos
 * @param {{ de: string, para: string }[]} arestas
 * @returns {(N & { posicao: { x: number, y: number } })[]}
 */
export function posicionarEmCamadas(nos, arestas) {
  const camadas = camadasDosNos(nos, arestas);
  /** @type {Map<number, string[]>} */
  const linhas = new Map();

  for (const no of nos) {
    const camada = /** @type {number} */ (camadas.get(no.id));

    linhas.set(camada, [...(linhas.get(camada) ?? []), no.id]);
  }

  return nos.map((no) => {
    const camada = /** @type {number} */ (camadas.get(no.id));
    const linha = /** @type {string[]} */ (linhas.get(camada));
    const coluna = linha.indexOf(no.id) - (linha.length - 1) * METADE;

    return {
      ...no,
      posicao: {
        x: coluna * ESPACO_ENTRE_NOS.HORIZONTAL,
        y: camada * ESPACO_ENTRE_NOS.VERTICAL,
      },
    };
  });
}
