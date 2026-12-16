/**
 * S2-G09 (ENT-13): a resposta cita a pergunta mais recente só quando o cliente mandou várias
 * mensagens seguidas desde a última do bot.
 */
import { describe, expect, it } from 'vitest';

import { mensagemParaCitar } from './citacao.js';

const saida = { id: 's1', direcao: 'saida', texto: 'Olá!' };

describe('mensagemParaCitar', () => {
  it('várias seguidas com pergunta: a pergunta mais recente', () => {
    expect(
      mensagemParaCitar([
        saida,
        { id: 'e1', direcao: 'entrada', texto: 'Tem o azul?' },
        { id: 'e2', direcao: 'entrada', texto: 'E entregam em Curitiba?' },
        { id: 'e3', direcao: 'entrada', texto: 'quero 2' },
      ]),
    ).toMatchObject({ id: 'e2' });
  });

  it('uma só: não cita', () => {
    expect(mensagemParaCitar([saida, { id: 'e1', direcao: 'entrada', texto: 'Tem?' }])).toBeNull();
  });

  it('várias sem pergunta: não cita', () => {
    expect(
      mensagemParaCitar([
        saida,
        { id: 'e1', direcao: 'entrada', texto: 'oi' },
        { id: 'e2', direcao: 'entrada', texto: 'quero o azul' },
      ]),
    ).toBeNull();
  });

  it('só conta depois da última do bot; mídia sem texto não conta', () => {
    expect(
      mensagemParaCitar([
        { id: 'e0', direcao: 'entrada', texto: 'Tem frete?' },
        saida,
        { id: 'e1', direcao: 'entrada', texto: null },
        { id: 'e2', direcao: 'entrada', texto: 'Tem o verde?' },
      ]),
    ).toBeNull();
  });

  it('histórico inválido: nada', () => {
    expect(mensagemParaCitar(/** @type {any} */ (null))).toBeNull();
  });
});
