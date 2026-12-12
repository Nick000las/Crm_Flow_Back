/**
 * @file Erro definitivo da extração de texto de um documento (corrompido, protegido, vazio,
 * grande demais): o job marca o documento `erro` com o motivo e não tenta de novo.
 */

export class ErroDeExtracao extends Error {
  /**
   * @param {string} motivo  valor de `MOTIVOS_DE_ERRO`
   * @param {unknown} [cause]
   */
  constructor(motivo, cause) {
    super(`extração: ${motivo}`, { cause });
    this.name = 'ErroDeExtracao';
    this.motivo = motivo;
  }
}
