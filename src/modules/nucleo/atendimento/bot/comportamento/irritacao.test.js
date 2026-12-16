/**
 * S2-G09 (ENT-09): a irritação é lida de forma conservadora. Casos adversariais: palavrão sozinho,
 * palavrão com elogio, maiúsculas de quem só escreve assim, "!!!" de animação, negação do elogio,
 * palavras parecidas e termos que só casam inteiros.
 */
import { describe, expect, it } from 'vitest';

import { IRRITACAO, MOTIVO_IRRITACAO } from './constants.js';
import { lerIrritacao, transbordoPorIrritacao } from './irritacao.js';

describe('lerIrritacao: transborda', () => {
  it.each([
    'Que absurdo, ninguém me responde!',
    'isso é uma FALTA DE RESPEITO',
    'Péssimo atendimento',
    'Estou cansada de esperar',
    'vocês estão me enrolando',
    'robô burro',
    'Palhaçada.',
  ])('frase forte: %s', (texto) => {
    expect(lerIrritacao(texto).irritado).toBe(true);
  });

  it.each([
    ['porra, já falei o meu CEP', ['frase_fraca', 'palavrao']],
    ['CADÊ O MEU PEDIDO??? QUE MERDA', ['palavrao', 'enfase']],
    ['já disse, não adianta', ['frase_fraca']],
    ['JÁ EXPLIQUEI TRÊS VEZES!!!', ['frase_fraca', 'enfase']],
    ['estou muito irritado, isso é ridículo', ['frase_fraca']],
  ])('dois sinais fracos: %s', (texto, sinais) => {
    const leitura = lerIrritacao(texto);

    expect(leitura.irritado).toBe(true);
    expect(leitura.sinais).toEqual(expect.arrayContaining(sinais));
  });

  it('elogio negado não protege: "não gostei, péssimo atendimento"', () => {
    expect(lerIrritacao('não gostei, péssimo atendimento').irritado).toBe(true);
  });
});

describe('lerIrritacao: NÃO transborda (conservadora)', () => {
  it.each([
    'porra',
    'Caralho, que demora pra abrir o app',
    'merda, esqueci a senha do app',
    'porra caralho',
  ])('palavrão isolado (um sinal só, mesmo repetido): %s', (texto) => {
    expect(lerIrritacao(texto).irritado).toBe(false);
  });

  it.each([
    'Porra, adorei o produto!!!',
    'CARALHO QUE TOP, OBRIGADO!!!',
    'puta que pariu, ficou perfeito',
    'que absurdo de lindo, amei',
  ])('palavrão ou ênfase em contexto positivo: %s', (texto) => {
    expect(lerIrritacao(texto).irritado).toBe(false);
  });

  it.each([
    'BOM DIA, QUERO SABER O PREÇO DO SOFÁ',
    'Quanto custa o frete???',
    'Oba!!! Chegou!!!',
    'quero comprar de novo',
    'Qual o prazo da entrega? Tem processamento rápido?',
    'Pode mandar o boleto, por favor',
    '',
  ])('pergunta ou animação comum: %s', (texto) => {
    expect(lerIrritacao(texto).irritado).toBe(false);
  });

  it('termos só casam inteiros ("descasou" não é "descaso", "puta" não casa "computador")', () => {
    expect(lerIrritacao('o fio descasou do computador!!!').irritado).toBe(false);
  });

  it('não é texto: nada', () => {
    expect(lerIrritacao(null)).toEqual({ irritado: false, pontos: 0, sinais: [] });
  });
});

describe('transbordoPorIrritacao', () => {
  it('desligada: nunca transborda', () => {
    expect(transbordoPorIrritacao({ ligado: false, texto: 'Que absurdo!' })).toBeNull();
  });

  it('ligada: a decisão de transbordo com o motivo e os sinais (sem termo)', () => {
    expect(transbordoPorIrritacao({ ligado: true, texto: 'Que absurdo!' })).toEqual({
      decisao: 'transbordar',
      motivo: MOTIVO_IRRITACAO,
      termo: null,
      resposta: null,
      contextoVersao: null,
      modelo: null,
      custoCentavos: null,
      fontes: { irritacao: { pontos: IRRITACAO.PONTOS_FORTE, sinais: ['frase_forte'] } },
    });
  });

  it('a auditoria nunca leva o texto do cliente', () => {
    const decisao = transbordoPorIrritacao({ ligado: true, texto: 'Que absurdo, João!' });

    expect(JSON.stringify(decisao)).not.toContain('João');
  });
});
