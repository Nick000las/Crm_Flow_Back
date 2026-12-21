/* eslint-disable no-magic-numbers -- valores de exemplo dos casos de teste */
import { randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { assertModule } from '#core/types/module.js';

import { campoNaoDito, falasCom, interpretarResposta, montarPedido, textoDoCliente } from './conversa.js';

const cliente = (texto) => ({ autor: 'cliente', texto });
const assistente = (texto) => ({ autor: 'assistente', texto });

describe('assistente: leitura da resposta do modelo', () => {
  it('aceita as formas combinadas, com ou sem cerca de código', () => {
    const pergunta = { situacao: 'pergunta', texto: 'Qual canal?' };

    expect(interpretarResposta(JSON.stringify(pergunta))).toEqual(pergunta);
    expect(interpretarResposta(`\`\`\`json\n${JSON.stringify(pergunta)}\n\`\`\``)).toEqual(pergunta);
  });

  it('recusa o que não é a forma combinada', () => {
    const invalidas = [
      'texto solto',
      'null',
      '[]',
      { situacao: 'pergunta', texto: ' ' },
      { situacao: 'proposta', acao: 'apagar', id: randomUUID(), dados: {} },
      { situacao: 'proposta', acao: 'alterar', dados: {} },
      { situacao: 'proposta', acao: 'criar', dados: 'x' },
    ];

    for (const invalida of invalidas) {
      const texto = typeof invalida === 'string' ? invalida : JSON.stringify(invalida);

      expect([texto, interpretarResposta(texto)]).toEqual([texto, null]);
    }
  });

  it('citação malformada não derruba a proposta: conta como não citada', () => {
    const lida = interpretarResposta('{"situacao":"proposta","acao":"criar","dados":{},"citacoes":3}');

    expect(lida).toMatchObject({ acao: 'criar', citacoes: {} });
  });
});

describe('assistente: só vale o que o cliente disse', () => {
  const conversa = [cliente('Avise por E-MAIL'), assistente('1 dia antes?'), cliente('às  terças')];

  it('compara sem acento, caixa e espaço, só nas falas do cliente', () => {
    expect(falasCom(conversa, 'por e-mail')).toHaveLength(1);
    expect(falasCom(conversa, 'AS TERCAS')).toHaveLength(1);
    expect(falasCom(conversa, '1 dia antes')).toEqual([]);
    // Não emenda duas falas para achar o trecho.
    expect(falasCom(conversa, 'e-mail às terças')).toEqual([]);
  });

  it('citação vazia, no meio de uma palavra ou que não é texto não prova nada', () => {
    for (const trecho of ['', ' ', 'a', 'mai', null, undefined, 1, {}]) {
      expect(falasCom(conversa, trecho)).toEqual([]);
    }
  });

  it('devolve o primeiro campo sem citação válida', () => {
    const decisivos = [
      { campo: 'canal', pergunta: 'Canal?', confirma: ({ trecho }) => trecho === 'e-mail' },
      { campo: 'quando', pergunta: 'Quando?', confirma: ({ trecho }) => trecho.startsWith('terca') },
    ];

    expect(campoNaoDito(decisivos, { canal: 'e-mail', quando: '1 dia' }, conversa)).toEqual(
      decisivos[1],
    );

    expect(campoNaoDito(decisivos, { canal: 'e-mail', quando: 'terças' }, conversa)).toBeUndefined();
  });

  it('trecho dito que não sustenta o valor conta como não dito', () => {
    const decisivos = [{ campo: 'canal', pergunta: 'Canal?', confirma: () => false }];

    expect(campoNaoDito(decisivos, { canal: 'e-mail' }, conversa)).toEqual(decisivos[0]);
  });

  it('o texto guardado é só o do cliente, no limite do banco e com o fim preservado', () => {
    expect(textoDoCliente(conversa)).toBe('Avise por E-MAIL\nàs  terças');

    const longo = textoDoCliente([cliente('x'.repeat(1500)), cliente('y'.repeat(1500))]);

    expect(longo).toHaveLength(2000);
    expect(longo.endsWith('y'.repeat(1500))).toBe(true);
  });

  it('a conversa vai ao modelo com os papéis certos depois das instruções', () => {
    const pedido = montarPedido('INSTRUÇÕES DO ALVO', conversa);

    expect(pedido.map(({ role }) => role)).toEqual(['system', 'user', 'assistant', 'user']);
    expect(pedido[0].content).toContain('INSTRUÇÕES DO ALVO');
  });
});

describe('assistente: contrato do módulo', () => {
  const alvo = {
    alvo: 'x.coisa',
    titulo: 'Coisa',
    contexto: async () => ({}),
    instrucoes: () => '',
    decisivos: () => [],
    conferir: async () => ({}),
  };
  const modulo = (alvos) => ({
    key: 'x',
    name: 'X',
    registerRoutes: async () => {},
    alvosDoAssistente: alvos,
  });

  it('alvo malformado falha na partida', () => {
    expect(() => assertModule(modulo([alvo]))).not.toThrow();
    expect(() => assertModule(modulo([{ ...alvo, alvo: 'y.coisa' }]))).toThrow(/prefixado/u);
    expect(() => assertModule(modulo([{ ...alvo, titulo: '' }]))).toThrow(/titulo/u);
    expect(() => assertModule(modulo([{ ...alvo, conferir: undefined }]))).toThrow(/conferir/u);
  });
});
