/** @file Erro da importação: carrega o motivo (lista fechada) e vira resposta 400 no service. */
import { MENSAGENS_DA_IMPORTACAO } from './constants.js';

export class ErroDeImportacao extends Error {
  /** @param {string} motivo */
  constructor(motivo) {
    super(MENSAGENS_DA_IMPORTACAO[motivo] ?? motivo);
    this.name = 'ErroDeImportacao';
    this.motivo = motivo;
  }
}
