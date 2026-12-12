/* eslint-disable no-magic-numbers -- latência de fixture */
import { describe, expect, it, vi } from 'vitest';

import { publicarNosDestinos, registrarDestino } from './destinos.js';

const EVENTO = Object.freeze({
  tipo: 'checagem',
  componente: 'api',
  estado: 'operacional',
  minuto: '2026-12-11T12:00:00.000Z',
  latenciaMs: 10,
  detalhe: null,
});

describe('destinos plugáveis da página de status', () => {
  it('entrega a cada destino; um que falha não atrapalha o outro', async () => {
    const recebidos = [];
    const erro = vi.spyOn(console, 'error').mockImplementation(() => {});
    const removerBom = registrarDestino({
      nome: 'bom',
      publicar: async (evento) => {
        recebidos.push(evento);
      },
    });
    const removerRuim = registrarDestino({
      nome: 'ruim',
      publicar: async () => {
        throw new Error('fora do ar');
      },
    });

    await expect(publicarNosDestinos([EVENTO])).resolves.toBeUndefined();
    expect(recebidos).toEqual([EVENTO]);
    expect(erro).toHaveBeenCalled();

    removerBom();
    removerRuim();
    await publicarNosDestinos([EVENTO]);
    expect(recebidos).toHaveLength(1);
    erro.mockRestore();
  });

  it('recusa destino sem nome ou sem publicar, e nome repetido', () => {
    expect(() => registrarDestino({ nome: 'x' })).toThrow(/publicar/);

    const remover = registrarDestino({ nome: 'unico', publicar: async () => {} });

    expect(() => registrarDestino({ nome: 'unico', publicar: async () => {} })).toThrow(
      /já registrado/,
    );

    remover();
  });
});
