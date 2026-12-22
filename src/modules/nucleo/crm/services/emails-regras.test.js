/* eslint-disable no-magic-numbers -- tamanhos e datas de fixture */
import { describe, expect, it } from 'vitest';

import { htmlParaTexto, semCitacao } from '#core/email/conteudo-recebido.js';

import {
  ehAutomatica,
  ehDoDominio,
  enderecoAceito,
  enderecoDeResposta,
  enderecoDoNome,
  enderecosDaPlataforma,
  idDaMensagem,
  inicioDoDia,
  limpar,
  respondeA,
} from './emails-regras.js';

const DOMINIO = 'respostas.exemplo.com';
const ID = '0f8fad5b-d9cb-469f-a165-70867728950e';

describe('endereço da empresa', () => {
  it('sai do nome, sem acento e no tamanho', () => {
    expect(enderecoDoNome('Clínica São João')).toBe('clinica-sao-joao');
    expect(enderecoDoNome('  Ação & Cia. LTDA  ')).toBe('acao-cia-ltda');
    expect(enderecoDoNome('a'.repeat(80))).toBe('a'.repeat(30));
  });

  it('nome reservado, curto, vazio ou repetido ganha sufixo, e sempre é aceito', () => {
    for (const nome of ['Suporte', 'X', '日本', '---', 'A'.repeat(80)]) {
      const endereco = enderecoDoNome(nome, { comSufixo: nome.length > 40 });

      expect(endereco).toMatch(/-[0-9a-f]{6}$/);
      expect(enderecoAceito(endereco), endereco).toBe(true);
    }
  });

  it('o de resposta volta com o id, em maiúsculas também, e cabe nos 64 da norma', () => {
    const resposta = enderecoDeResposta('a'.repeat(30), ID, DOMINIO);

    expect(resposta.split('@')[0].length).toBeLessThanOrEqual(64);

    expect(enderecosDaPlataforma([resposta.toUpperCase()], DOMINIO)).toEqual([
      { endereco: 'a'.repeat(30), codigo: ID },
    ]);
  });

  it('ignora outros domínios e código que não é um id', () => {
    expect(
      enderecosDaPlataforma(
        ['x@outro.com', `x@y@${DOMINIO}`, `x@sub.${DOMINIO}`, `loja+promo@${DOMINIO}`],
        DOMINIO,
      ),
    ).toEqual([{ endereco: 'loja', codigo: null }]);

    expect(ehDoDominio(`a@X${DOMINIO}`, DOMINIO)).toBe(false);
    expect(ehDoDominio(null, DOMINIO)).toBe(false);
  });
});

describe('o que chega', () => {
  it.each([
    [{ 'auto-submitted': 'auto-replied' }, true],
    [{ 'auto-submitted': 'No' }, false],
    [{ precedence: 'Bulk' }, true],
    [{ 'x-autoreply': 'yes' }, true],
    [{}, false],
  ])('%j automática: %s', (cabecalhos, esperado) => {
    expect(ehAutomatica(cabecalhos)).toBe(esperado);
  });

  it('o Message-ID só vale inteiro: não leva quebra de linha para o cabeçalho', () => {
    expect(idDaMensagem('<a@b.c>')).toBe('<a@b.c>');
    expect(idDaMensagem('<a@b.c>\r\nBcc: x@y.z')).toBeNull();
    expect(idDaMensagem(null)).toBeNull();
    expect(respondeA({ 'in-reply-to': '<a@b> <c@d>' })).toEqual(['<a@b>', '<c@d>']);
    expect(respondeA({})).toEqual([]);
  });

  it('limpar tira o NUL e o meio caractere do corte', () => {
    expect(limpar('a\u0000b', 10)).toBe('ab');
    expect(limpar('ab😀', 3)).toBe('ab\ufffd');
    expect(limpar('  ', 10)).toBeNull();
  });

  it('o dia começa à meia-noite da empresa', () => {
    expect(inicioDoDia(new Date('2026-12-21T02:00:00Z'), 'America/Sao_Paulo').toISOString()).toBe(
      '2026-12-20T03:00:00.000Z',
    );
  });

  it('conteúdo feito para travar o servidor termina rápido', () => {
    const inicio = Date.now();

    for (const html of ['<'.repeat(1e6), '&nbsp;'.repeat(160_000), '<br'.repeat(300_000)]) {
      htmlParaTexto(html);
    }

    for (const texto of [
      `em ${'1'.repeat(1e5)}`,
      'em 1\n'.repeat(20_000),
      '-'.repeat(1e5),
      ' '.repeat(1e5),
    ]) {
      semCitacao(texto);
    }

    expect(Date.now() - inicio).toBeLessThan(2000);
  });
});
