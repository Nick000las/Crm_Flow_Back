/**
 * @file O provedor de envio dos lembretes (S2-B06): a única porta por onde um lembrete sai. O
 * padrão é o envio normal do C9 (fila, janela de 24 h, adaptador do canal, auditoria); os testes e
 * o worker de um ambiente sem rede injetam o seu. Um provedor é só `{ enviar(pedido) }`, com o
 * mesmo pedido e resultado de `enviarMensagem` (C9).
 */
import { enviarMensagem } from '#modules/nucleo/atendimento/envio/services/envio.service.js';

/**
 * @typedef {object} ProvedorDeLembretes
 * @property {(pedido: Parameters<typeof enviarMensagem>[0]) => Promise<Awaited<ReturnType<typeof enviarMensagem>>>} enviar
 */

/** @type {ProvedorDeLembretes} */
export const provedorPadrao = Object.freeze({
  enviar: (pedido) => enviarMensagem(pedido),
});
