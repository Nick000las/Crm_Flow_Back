import { describe, expect, it } from 'vitest';

import { PALAVRAS_DE_RISCO_PADRAO, PEDIDO_HUMANO_PADRAO } from './constants.js';
import { detectarGatilho, gatilhoDoMotivo, juntarTermos, normalizarTermo } from './gatilhos.js';

const LISTAS = {
  pedidoHumano: PEDIDO_HUMANO_PADRAO,
  palavrasDeRisco: PALAVRAS_DE_RISCO_PADRAO,
  assuntosParaHumano: ['cancelamento de contrato', 'reembolso'],
};

describe('detectarGatilho (S1-D04)', () => {
  it('TRA-01: o cliente pede uma pessoa', () => {
    expect(detectarGatilho('Quero falar com uma PESSOA, por favor!', LISTAS)).toEqual({
      gatilho: 'pedido_do_cliente',
      motivo: 'pedido_do_cliente',
      termo: 'falar com uma pessoa',
    });

    expect(detectarGatilho('me passa pra um atendente', LISTAS)).toMatchObject({
      gatilho: 'pedido_do_cliente',
      termo: 'atendente',
    });
  });

  it('TRA-02: assunto que o dono manda para humano é regra', () => {
    expect(detectarGatilho('Como faço o reembolso?', LISTAS)).toEqual({
      gatilho: 'regra',
      motivo: 'assunto_do_dono',
      termo: 'reembolso',
    });
  });

  it('TRA-12: palavra de risco, sem acento e sem diferenciar maiúscula', () => {
    expect(detectarGatilho('Vou chamar a POLÍCIA e a Justiça', LISTAS)).toMatchObject({
      gatilho: 'palavra_de_risco',
      motivo: 'palavra_de_risco',
    });
  });

  it('risco vem antes do pedido de humano, e o pedido antes do assunto do dono', () => {
    expect(detectarGatilho('atendente, vou no procon', LISTAS)?.gatilho).toBe('palavra_de_risco');

    expect(detectarGatilho('atendente, quero reembolso', LISTAS)?.gatilho).toBe(
      'pedido_do_cliente',
    );
  });

  it('casa palavra inteira: "processamento" não é "processar"', () => {
    expect(detectarGatilho('o processamento do pedido demorou', LISTAS)).toBeNull();
    expect(detectarGatilho('qual o horário?', LISTAS)).toBeNull();
  });

  it('sem texto: null', () => {
    expect(detectarGatilho('', LISTAS)).toBeNull();
    expect(detectarGatilho(null, LISTAS)).toBeNull();
    expect(detectarGatilho('🙂', LISTAS)).toBeNull();
  });
});

describe('gatilhoDoMotivo', () => {
  it('os motivos da rodada do bot são regra', () => {
    expect(gatilhoDoMotivo('pedido_do_cliente')).toBe('pedido_do_cliente');
    expect(gatilhoDoMotivo('palavra_de_risco')).toBe('palavra_de_risco');
    expect(gatilhoDoMotivo('assunto_do_dono')).toBe('regra');
    expect(gatilhoDoMotivo('decisao_do_modelo')).toBe('regra');
    expect(gatilhoDoMotivo('sem_ia')).toBe('regra');
  });
});

describe('normalizarTermo e juntarTermos', () => {
  it('tira acento, pontuação e repetição', () => {
    expect(normalizarTermo('  Reclame-Aqui!! ')).toBe('reclame aqui');
    expect(juntarTermos(['Procon'], ['procon', 'PROCÓN', 'golpe'])).toEqual(['Procon', 'golpe']);
  });
});
