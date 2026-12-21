/**
 * @file Tira a cerca de código do Markdown que alguns modelos de IA põem em volta do JSON.
 */

/** @param {string} texto */
export function semCerca(texto) {
  const cercado = /^```(?:json)?\s*([\s\S]*?)\s*```$/iu.exec(texto.trim());

  return cercado ? cercado[1] : texto.trim();
}
