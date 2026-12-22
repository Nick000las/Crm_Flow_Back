import { describe, expect, it } from 'vitest';

import {
  acoesBloqueadasNosPedidos,
  assuntosNaResposta,
  assuntosPedidosPeloCliente,
  autonomiaDoAssunto,
  tetoParaOTexto,
} from './assuntos.js';

// Números dos casos (no-magic-numbers).
const DEZ = 10;
const CINCO = 5;
const NAO_E_NOME = 42;
const TETO = { percentualMaximo: DEZ };

/**
 * S3-A07: os assuntos "Informar preço" e "Dar desconto" (funções puras): o padrão é o de antes,
 * valor fora da lista do assunto vale o padrão, e a detecção só pesa com o assunto bloqueado.
 */

const mapa = (niveis) => new Map(Object.entries(niveis));
const BLOQUEADOS = mapa({ informar_preco: 'bloqueado', aplicar_desconto: 'bloqueado' });

describe('autonomiaDoAssunto', () => {
  it('sem escolha, ou com nível que o assunto não aceita, vale "Faz sozinho" (como antes)', () => {
    expect(autonomiaDoAssunto(new Map(), 'informar_preco')).toBe('autonomo');

    expect(autonomiaDoAssunto(mapa({ informar_preco: 'sombra' }), 'informar_preco')).toBe(
      'autonomo',
    );

    expect(autonomiaDoAssunto(null, 'aplicar_desconto')).toBe('autonomo');

    expect(autonomiaDoAssunto(mapa({ aplicar_desconto: 'sombra' }), 'aplicar_desconto')).toBe(
      'sombra',
    );
  });
});

describe('tetoParaOTexto', () => {
  it('o teto do dono só com o desconto em "Faz sozinho" (ou sem escolha)', () => {
    expect(tetoParaOTexto(TETO, new Map())).toBe(TETO);
    expect(tetoParaOTexto(TETO, mapa({ aplicar_desconto: 'autonomo' }))).toBe(TETO);
    expect(tetoParaOTexto(TETO, mapa({ aplicar_desconto: 'sombra' }))).toBeNull();
    expect(tetoParaOTexto(TETO, mapa({ aplicar_desconto: 'desligado' }))).toBeNull();
    expect(tetoParaOTexto(TETO, mapa({ aplicar_desconto: 'bloqueado' }))).toBeNull();
  });

  it('sem a porta do teto (`undefined`), continua sem a checagem', () => {
    expect(tetoParaOTexto(undefined, mapa({ aplicar_desconto: 'sombra' }))).toBeUndefined();
  });
});

describe('assuntosPedidosPeloCliente', () => {
  it.each([
    ['Quanto custa?', ['informar_preco']],
    ['qual o preço da instalação', ['informar_preco']],
    ['Tem DESCONTO à vista?', ['aplicar_desconto']],
    ['faria por 900?', ['aplicar_desconto']],
    ['negocia o valor?', ['informar_preco', 'aplicar_desconto']],
  ])('"%s"', (texto, esperado) => {
    expect(assuntosPedidosPeloCliente(BLOQUEADOS, texto)).toEqual(esperado);
  });

  it.each(['Faz por favor o agendamento', 'Bom dia!', '', null])('sem pedido: "%s"', (texto) => {
    expect(assuntosPedidosPeloCliente(BLOQUEADOS, texto)).toEqual([]);
  });

  it('com o assunto fora de "Bloqueado", nada pesa (o bot segue como antes)', () => {
    expect(assuntosPedidosPeloCliente(new Map(), 'Quanto custa? Tem desconto?')).toEqual([]);

    expect(
      assuntosPedidosPeloCliente(mapa({ aplicar_desconto: 'desligado' }), 'Tem desconto?'),
    ).toEqual([]);
  });
});

describe('assuntosNaResposta', () => {
  it('valor em reais toca o preço; percentual ou a palavra desconto tocam o desconto', () => {
    expect(assuntosNaResposta(BLOQUEADOS, 'Fica R$ 99,90.')).toEqual(['informar_preco']);

    expect(assuntosNaResposta(BLOQUEADOS, 'Sai com 10% off de desconto')).toEqual([
      'aplicar_desconto',
    ]);

    expect(assuntosNaResposta(BLOQUEADOS, 'Qual horário prefere?')).toEqual([]);
    expect(assuntosNaResposta(new Map(), 'Fica R$ 99,90 com desconto')).toEqual([]);
  });
});

describe('acoesBloqueadasNosPedidos', () => {
  const ferramentas = {
    cancelar_agendamento: { nome: 'cancelar_agendamento' },
    montar_orcamento: {
      nome: 'montar_orcamento',
      assuntos: (dados) => (dados?.descontoPercentual ? ['aplicar_desconto'] : []),
    },
  };
  const obter = (nome) => ferramentas[nome] ?? null;

  it('a ação bloqueada, o assunto do pedido e nada para nome desconhecido', () => {
    const autonomias = mapa({ cancelar_agendamento: 'bloqueado', aplicar_desconto: 'bloqueado' });

    expect(
      acoesBloqueadasNosPedidos({
        autonomias,
        obter,
        pedidos: [
          { nome: 'cancelar_agendamento', entrada: {} },
          { nome: 'montar_orcamento', entrada: { descontoPercentual: CINCO } },
          { nome: 'montar_orcamento', entrada: {} },
          { nome: 'inventada', entrada: {} },
          { nome: NAO_E_NOME, entrada: {} },
        ],
      }),
    ).toEqual(['cancelar_agendamento', 'aplicar_desconto']);
  });
});
