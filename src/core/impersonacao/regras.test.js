import { describe, expect, it } from 'vitest';

import { AppError } from '#core/errors/app-error.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  ESTADO_IMPERSONACAO,
  LIMITES_IMPERSONACAO,
  MODO_IMPERSONACAO,
  ROTA_BLOQUEADA_NA_IMPERSONACAO,
  ROTA_DE_LEITURA,
  rotaDeModuloSensivel,
} from './constants.js';
import { bloqueioNaSessao, estadoEfetivo, respostaDoDono, segundosDoToken } from './regras.js';

const AGORA = new Date('2026-12-11T12:00:00Z');
const UM_SEGUNDO_MS = 1000;
const DURACAO_PEDIDA = 120;
const DURACAO_MENOR = 30;
const ABAIXO_DO_MINIMO = LIMITES_IMPERSONACAO.DURACAO_MIN_MINUTOS - 1;
const MINUTOS_RESTANTES = 5;
const SEGUNDOS_POR_MINUTO = 60;

const depois = (ms) => new Date(AGORA.getTime() + ms);

describe('estadoEfetivo', () => {
  it.each([ESTADO_IMPERSONACAO.PENDENTE, ESTADO_IMPERSONACAO.APROVADA])(
    '%s antes do prazo continua como está; no prazo vira expirada',
    (estado) => {
      expect(estadoEfetivo({ estado, expiraEm: depois(UM_SEGUNDO_MS) }, AGORA)).toBe(estado);

      expect(estadoEfetivo({ estado, expiraEm: AGORA }, AGORA)).toBe(
        ESTADO_IMPERSONACAO.EXPIRADA,
      );
    },
  );

  it.each([
    ESTADO_IMPERSONACAO.RECUSADA,
    ESTADO_IMPERSONACAO.CANCELADA,
    ESTADO_IMPERSONACAO.REVOGADA,
    ESTADO_IMPERSONACAO.ENCERRADA,
  ])('%s não muda com o relógio', (estado) => {
    expect(estadoEfetivo({ estado, expiraEm: depois(-UM_SEGUNDO_MS) }, AGORA)).toBe(estado);
  });
});

describe('respostaDoDono', () => {
  const pedidoAcao = { modoPedido: MODO_IMPERSONACAO.ACAO, duracaoPedidaMinutos: DURACAO_PEDIDA };
  const pedidoLeitura = {
    modoPedido: MODO_IMPERSONACAO.LEITURA,
    duracaoPedidaMinutos: DURACAO_PEDIDA,
  };

  it('sem resposta, vale o pedido', () => {
    expect(respostaDoDono(pedidoAcao, {})).toEqual({
      modo: MODO_IMPERSONACAO.ACAO,
      duracaoMinutos: DURACAO_PEDIDA,
      // Pedido sem módulo sensível: nada a conceder.
      modulosSensiveis: [],
    });
  });

  it('o DONO reduz o modo e a duração', () => {
    expect(
      respostaDoDono(pedidoAcao, {
        modo: MODO_IMPERSONACAO.LEITURA,
        duracaoMinutos: DURACAO_MENOR,
      }),
    ).toEqual({
      modo: MODO_IMPERSONACAO.LEITURA,
      duracaoMinutos: DURACAO_MENOR,
      modulosSensiveis: [],
    });
  });

  it('o DONO não aumenta o modo (400)', () => {
    expect(() => respostaDoDono(pedidoLeitura, { modo: MODO_IMPERSONACAO.ACAO })).toThrow(
      AppError,
    );
  });

  it.each([DURACAO_PEDIDA + 1, ABAIXO_DO_MINIMO])(
    'duração %i (acima da pedida ou abaixo do mínimo) dá 400',
    (duracaoMinutos) => {
      expect(() => respostaDoDono(pedidoAcao, { duracaoMinutos })).toThrow(
        expect.objectContaining({ code: ERROR_CODES.VALIDATION_ERROR }),
      );
    },
  );
});

describe('bloqueioNaSessao', () => {
  it.each(['GET', 'HEAD'])('leitura deixa %s passar', (metodo) => {
    expect(bloqueioNaSessao({ modo: MODO_IMPERSONACAO.LEITURA, metodo })).toBeNull();
  });

  it.each(['POST', 'PUT', 'PATCH', 'DELETE'])('leitura recusa %s', (metodo) => {
    expect(bloqueioNaSessao({ modo: MODO_IMPERSONACAO.LEITURA, metodo })).toBe(
      ERROR_CODES.IMPERSONACAO_SOMENTE_LEITURA,
    );
  });

  it('leitura deixa passar a busca por POST marcada como leitura', () => {
    expect(
      bloqueioNaSessao({ modo: MODO_IMPERSONACAO.LEITURA, metodo: 'POST', config: ROTA_DE_LEITURA }),
    ).toBeNull();
  });

  it('ação escreve', () => {
    expect(bloqueioNaSessao({ modo: MODO_IMPERSONACAO.ACAO, metodo: 'DELETE' })).toBeNull();
  });

  it.each(Object.values(MODO_IMPERSONACAO))('rota bloqueada recusa no modo %s', (modo) => {
    expect(
      bloqueioNaSessao({ modo, metodo: 'POST', config: ROTA_BLOQUEADA_NA_IMPERSONACAO }),
    ).toBe(ERROR_CODES.IMPERSONACAO_ACAO_BLOQUEADA);
  });
});

describe('módulo sensível (decisão de 20/12)', () => {
  const pedido = {
    modoPedido: MODO_IMPERSONACAO.ACAO,
    duracaoPedidaMinutos: DURACAO_PEDIDA,
    modulosSensiveisPedidos: ['financeiro'],
  };
  const config = rotaDeModuloSensivel('financeiro');

  it('sem resposta, o DONO concede o que foi pedido; pode negar', () => {
    expect(respostaDoDono(pedido, {}).modulosSensiveis).toEqual(['financeiro']);
    expect(respostaDoDono(pedido, { modulosSensiveis: [] }).modulosSensiveis).toEqual([]);
  });

  it('o DONO não concede o que não foi pedido (400)', () => {
    expect(() =>
      respostaDoDono({ ...pedido, modulosSensiveisPedidos: [] }, { modulosSensiveis: ['financeiro'] }),
    ).toThrow(AppError);
  });

  it('sem a concessão, a rota do módulo é negada até no GET', () => {
    expect(
      bloqueioNaSessao({ modo: MODO_IMPERSONACAO.ACAO, metodo: 'GET', config, modulosSensiveis: [] }),
    ).toBe(ERROR_CODES.IMPERSONACAO_MODULO_NEGADO);
  });

  it('com a concessão, só lê, mesmo no modo ação', () => {
    const sessao = { modo: MODO_IMPERSONACAO.ACAO, config, modulosSensiveis: ['financeiro'] };

    expect(bloqueioNaSessao({ ...sessao, metodo: 'GET' })).toBeNull();

    expect(bloqueioNaSessao({ ...sessao, metodo: 'POST' })).toBe(
      ERROR_CODES.IMPERSONACAO_SOMENTE_LEITURA,
    );
  });

  it('rota comum segue o modo, sem depender da concessão', () => {
    expect(
      bloqueioNaSessao({ modo: MODO_IMPERSONACAO.ACAO, metodo: 'POST', modulosSensiveis: [] }),
    ).toBeNull();
  });
});

describe('segundosDoToken', () => {
  it('no máximo o de um access token', () => {
    expect(segundosDoToken(depois(DURACAO_PEDIDA * SEGUNDOS_POR_MINUTO * UM_SEGUNDO_MS), AGORA)).toBe(
      LIMITES_IMPERSONACAO.TOKEN_MAX_SEGUNDOS,
    );
  });

  it('nunca além do fim da sessão', () => {
    expect(
      segundosDoToken(depois(MINUTOS_RESTANTES * SEGUNDOS_POR_MINUTO * UM_SEGUNDO_MS), AGORA),
    ).toBe(MINUTOS_RESTANTES * SEGUNDOS_POR_MINUTO);
  });
});
