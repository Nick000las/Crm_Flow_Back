import { Buffer } from 'node:buffer';

import { describe, expect, it } from 'vitest';

import { erroNaoEncontrado } from '#core/errors/app-error.js';

import { CODIGO_ERRO_DESCONHECIDO, CONSUMO_DE_EVENTOS, SEQ_ZERADO } from './constants.js';
import {
  casaTipo,
  codificarToken,
  codigoDoErro,
  decodificarToken,
  esperaDaTentativa,
  posicaoAntesDe,
  posicaoDe,
  semPosicao,
} from './regras.js';

const { ESPERA_BASE_SEGUNDOS, ESPERA_FATOR, ESPERA_TETO_SEGUNDOS, MAX_CODIGO_ERRO } =
  CONSUMO_DE_EVENTOS;
const QUANTAS_FALHAS = 4;
const PRIMEIRAS_FALHAS = Array.from({ length: QUANTAS_FALHAS }, (_, indice) => indice + 1);
const MUITAS_FALHAS = 50;

describe('casaTipo', () => {
  it('curinga no fim casa o prefixo, e só ele', () => {
    expect(casaTipo(['deal.*'], 'deal.updated')).toBe(true);
    expect(casaTipo(['deal.*'], 'deal')).toBe(false);
    expect(casaTipo(['deal.*'], 'person.updated')).toBe(false);
    expect(casaTipo(['deal.*'], 'dealer.updated')).toBe(false);
  });

  it('nome exato casa só ele', () => {
    expect(casaTipo(['form.submitted'], 'form.submitted')).toBe(true);
    expect(casaTipo(['form.submitted'], 'form.submitted.x')).toBe(false);
  });

  it('`*` casa tudo, e a lista casa se algum casar', () => {
    expect(casaTipo(['*'], 'qualquer.coisa')).toBe(true);
    expect(casaTipo(['deal.*', 'person.merged'], 'person.merged')).toBe(true);
    expect(casaTipo(['deal.*', 'person.merged'], 'person.updated')).toBe(false);
  });
});

describe('esperaDaTentativa', () => {
  it('multiplica pelo fator a cada falha, a partir da base', () => {
    expect(PRIMEIRAS_FALHAS.map(esperaDaTentativa)).toEqual(
      PRIMEIRAS_FALHAS.map((n) => ESPERA_BASE_SEGUNDOS * ESPERA_FATOR ** (n - 1)),
    );

    expect(esperaDaTentativa(1)).toBe(ESPERA_BASE_SEGUNDOS);
  });

  it('para no teto', () => {
    expect(esperaDaTentativa(MUITAS_FALHAS)).toBe(ESPERA_TETO_SEGUNDOS);
  });
});

describe('codigoDoErro', () => {
  it('usa o code do AppError, nunca a mensagem', () => {
    const erro = erroNaoEncontrado('Fulano sumiu');

    expect(codigoDoErro(erro)).toBe(erro.code);
    expect(codigoDoErro(erro)).not.toContain('Fulano');
  });

  it('sem code, usa o name; sem nada, o código padrão', () => {
    expect(codigoDoErro(new TypeError('dado pessoal'))).toBe('TypeError');
    expect(codigoDoErro('texto')).toBe(CODIGO_ERRO_DESCONHECIDO);
    expect(codigoDoErro(null)).toBe(CODIGO_ERRO_DESCONHECIDO);
  });

  it('corta no tamanho da coluna', () => {
    expect(codigoDoErro({ code: 'X'.repeat(MAX_CODIGO_ERRO + MAX_CODIGO_ERRO) })).toHaveLength(
      MAX_CODIGO_ERRO,
    );
  });
});

describe('token do lote', () => {
  it('vai e volta', () => {
    const dados = {
      consumidor: 'quadro',
      tenantId: '00000000-0000-0000-0000-000000000001',
      posicao: posicaoAntesDe('123'),
      reserva: '2026-11-24 10:00:00.123456+00',
    };

    expect(decodificarToken(codificarToken(dados))).toEqual(dados);
    expect(dados.posicao).toEqual({ txid: '123', seq: SEQ_ZERADO });
  });

  it('recusa token mal formado', () => {
    expect(() => decodificarToken('nao-e-token')).toThrow(/inválido/);

    expect(() => decodificarToken(Buffer.from('{"c":"x"}').toString('base64url'))).toThrow(
      /inválido/,
    );
  });
});

it('semPosicao entrega o evento do contrato, sem a posição interna', () => {
  const evento = { id: 'e1', tipo: 'deal.updated', txid: '9', seq: '3' };

  expect(semPosicao(evento)).toEqual({ id: 'e1', tipo: 'deal.updated' });
  expect(posicaoDe(evento)).toEqual({ txid: '9', seq: '3' });
});
