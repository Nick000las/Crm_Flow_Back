/* eslint-disable no-magic-numbers -- centavos, datas e linhas de fixture */
import { Buffer } from 'node:buffer';

import { describe, expect, it } from 'vitest';

import { lerExtrato, valorEmCentavos } from './extrato.leitor.js';

/**
 * M7.2: o leitor de extrato (OFX e CSV), sem banco. Dinheiro em centavos inteiros e com sinal
 * (positivo = entrada, negativo = saída); o mesmo arquivo lido duas vezes dá as mesmas chaves.
 */

const bytes = (texto, codificacao = 'utf8') => Buffer.from(texto, codificacao);

const OFX = `OFXHEADER:100
DATA:OFXSGML
VERSION:102
CHARSET:1252

<OFX>
<BANKMSGSRSV1><STMTTRNRS><STMTRS>
<BANKTRANLIST>
<STMTTRN>
<TRNTYPE>CREDIT
<DTPOSTED>20261203120000[-3:BRT]
<TRNAMT>1500.50
<FITID>A1
<MEMO>PIX RECEBIDO JOÃO
</STMTTRN>
<STMTTRN>
<TRNTYPE>DEBIT
<DTPOSTED>20261204
<TRNAMT>-89.9
<FITID>A2
<NAME>TARIFA
<MEMO>Tarifa mensal
</STMTTRN>
</BANKTRANLIST>
</STMTRS></STMTTRNRS></BANKMSGSRSV1>
</OFX>`;

describe('valorEmCentavos', () => {
  it.each([
    ['1500.50', 150_050],
    ['-89.9', -8990],
    ['1.234,56', 123_456],
    ['-1.234,56', -123_456],
    ['R$ 12,5', 1250],
    ['(12,50)', -1250],
    ['+7', 700],
    ['0,05', 5],
    ['1.234', 123_400],
  ])('%s → %i', (texto, centavos) => {
    expect(valorEmCentavos(texto)).toBe(centavos);
  });

  it.each(['', 'abc', '1,2,3x', '12,345', '--5'])('"%s" não é valor', (texto) => {
    expect(valorEmCentavos(texto)).toBeNull();
  });
});

describe('OFX', () => {
  it('lê data, valor com sinal, descrição e FITID (SGML, com fuso na data)', () => {
    const { formato, linhas } = lerExtrato(bytes(OFX, 'latin1'));

    expect(formato).toBe('ofx');

    expect(linhas).toEqual([
      { data: '2026-12-03', descricao: 'PIX RECEBIDO JOÃO', valorCentavos: 150_050, idExterno: 'A1|2026-12-03|150050' },
      { data: '2026-12-04', descricao: 'TARIFA - Tarifa mensal', valorCentavos: -8990, idExterno: 'A2|2026-12-04|-8990' },
    ]);
  });

  it('lê OFX em XML com tags fechadas, em UTF-8', () => {
    const xml = `<?xml version="1.0"?><OFX><STMTTRN><DTPOSTED>20261201</DTPOSTED><TRNAMT>-10.00</TRNAMT><FITID>X9</FITID><MEMO>Café</MEMO></STMTTRN></OFX>`;
    const { linhas } = lerExtrato(bytes(xml));

    expect(linhas).toEqual([
      { data: '2026-12-01', descricao: 'Café', valorCentavos: -1000, idExterno: 'X9|2026-12-01|-1000' },
    ]);
  });

  it('FITID repetido no mesmo arquivo ganha sufixo; sem FITID, a chave vem do conteúdo', () => {
    const duas = `<OFX>
<STMTTRN><DTPOSTED>20261201<TRNAMT>-5.00<FITID>0<MEMO>a</STMTTRN>
<STMTTRN><DTPOSTED>20261201<TRNAMT>-5.00<FITID>0<MEMO>a</STMTTRN>
<STMTTRN><DTPOSTED>20261202<TRNAMT>3.00<MEMO>b</STMTTRN>
</OFX>`;
    const { linhas } = lerExtrato(bytes(duas));
    const chaves = linhas.map((linha) => linha.idExterno);

    expect(new Set(chaves).size).toBe(3);
    expect(chaves[0]).toBe('0|2026-12-01|-500');
    expect(chaves[1]).toBe('0|2026-12-01|-500#2');
    expect(lerExtrato(bytes(duas)).linhas.map((linha) => linha.idExterno)).toEqual(chaves);
  });

  it('o mesmo FITID em outro dia ou valor é outro movimento (banco que repete o FITID)', () => {
    const arquivo = (dia) =>
      `<OFX><STMTTRN><DTPOSTED>${dia}<TRNAMT>-5.00<FITID>0001<MEMO>a</STMTTRN></OFX>`;
    const [a] = lerExtrato(bytes(arquivo('20261205'))).linhas;
    const [b] = lerExtrato(bytes(arquivo('20261220'))).linhas;

    expect(a.idExterno).not.toBe(b.idExterno);
    expect(lerExtrato(bytes(arquivo('20261205'))).linhas[0].idExterno).toBe(a.idExterno);
  });

  it('no OFX o ponto é sempre decimal: 3 casas não viram milhar', () => {
    expect(() =>
      lerExtrato(bytes(`<OFX><STMTTRN><DTPOSTED>20261201<TRNAMT>-10.500<FITID>1</STMTTRN></OFX>`)),
    ).toThrowError(/movimento 1/);
  });

  it('movimento de valor zero é descartado e contado', () => {
    const { linhas, descartadas } = lerExtrato(
      bytes(`<OFX><STMTTRN><DTPOSTED>20261201<TRNAMT>0.00<FITID>z</STMTTRN></OFX>`),
    );

    expect(linhas).toEqual([]);
    expect(descartadas).toBe(1);
  });

  it('data ou valor inválidos dão 400 com a posição', () => {
    expect(() =>
      lerExtrato(bytes(`<OFX><STMTTRN><DTPOSTED>20261340<TRNAMT>1.00<FITID>1</STMTTRN></OFX>`)),
    ).toThrowError(/movimento 1/);

    expect(() =>
      lerExtrato(bytes(`<OFX><STMTTRN><DTPOSTED>20261201<TRNAMT>x<FITID>1</STMTTRN></OFX>`)),
    ).toThrowError(/movimento 1/);
  });
});

describe('CSV', () => {
  const CSV = `Data;Histórico;Valor
03/12/2026;PIX RECEBIDO;"1.500,50"
04/12/2026;"TARIFA; mensal";-89,90
2026-12-05;Depósito;10,00
`;

  it('acha as colunas pelo nome, com ; , datas dd/mm/aaaa e aaaa-mm-dd e aspas', () => {
    const { formato, linhas } = lerExtrato(bytes(CSV));

    expect(formato).toBe('csv');

    expect(linhas.map(({ data, descricao, valorCentavos }) => [data, descricao, valorCentavos])).toEqual([
      ['2026-12-03', 'PIX RECEBIDO', 150_050],
      ['2026-12-04', 'TARIFA; mensal', -8990],
      ['2026-12-05', 'Depósito', 1000],
    ]);
  });

  it('aceita vírgula, tabulação, BOM e cabeçalho em inglês', () => {
    const virgula = lerExtrato(bytes('﻿date,description,amount\n2026-12-01,Pix,"1,50"\n')).linhas;
    const tab = lerExtrato(bytes('data\tmemo\tvalor\n01/12/2026\tPix\t-2,00\n')).linhas;

    expect(virgula[0]).toMatchObject({ data: '2026-12-01', valorCentavos: 150 });
    expect(tab[0]).toMatchObject({ data: '2026-12-01', valorCentavos: -200 });
  });

  it('linhas iguais no arquivo não se fundem, e o mesmo arquivo dá as mesmas chaves', () => {
    const dupla = 'data;descricao;valor\n01/12/2026;Café;-5,00\n01/12/2026;Café;-5,00\n';
    const chaves = lerExtrato(bytes(dupla)).linhas.map((linha) => linha.idExterno);

    expect(new Set(chaves).size).toBe(2);
    expect(lerExtrato(bytes(dupla)).linhas.map((linha) => linha.idExterno)).toEqual(chaves);
  });

  it('aspas no meio do campo são texto; aspas abertas até o fim dão 400', () => {
    const { linhas } = lerExtrato(bytes('data;descricao;valor\n01/12/2026;TV 50" LG;-10,00\n02/12/2026;B;1,00\n'));

    expect(linhas.map((linha) => linha.descricao)).toEqual(['TV 50" LG', 'B']);

    expect(() => lerExtrato(bytes('data;descricao;valor\n01/12/2026;"aberta;1,00\n'))).toThrowError(
      /aspas/,
    );
  });

  it('caractere de controle some da descrição', () => {
    const { linhas } = lerExtrato(bytes('data;descricao;valor\n01/12/2026;a\u0000b;1,00\n'));

    expect(linhas[0].descricao).toBe('a b');
  });

  it('um valor gigante é recusado na hora, sem travar', () => {
    const inicio = Date.now();

    expect(valorEmCentavos(`${'1'.repeat(200_000)}x`)).toBeNull();

    expect(() =>
      lerExtrato(bytes(`data;descricao;valor\n01/12/2026;x;${'1'.repeat(200_000)}x\n`)),
    ).toThrowError(/linha 2/);

    expect(Date.now() - inicio).toBeLessThan(1000);
  });

  it('sem coluna de data, descrição ou valor: 400 dizendo o layout', () => {
    expect(() => lerExtrato(bytes('a;b\n1;2\n'))).toThrowError(/data.*descri.*valor/is);
  });

  it('linha com data ou valor inválido: 400 com o número da linha', () => {
    expect(() => lerExtrato(bytes('data;descricao;valor\n31/02/2026;x;1,00\n'))).toThrowError(
      /linha 2/,
    );

    expect(() => lerExtrato(bytes('data;descricao;valor\n01/12/2026;x;abc\n'))).toThrowError(
      /linha 2/,
    );
  });
});

describe('limites e vazio', () => {
  it('arquivo vazio, sem movimentos ou passando de 5000 linhas: 400', () => {
    expect(() => lerExtrato(bytes(''))).toThrowError();
    expect(() => lerExtrato(bytes('data;descricao;valor\n'))).toThrowError(/nenhum movimento/i);

    const grande = `data;descricao;valor\n${'01/12/2026;x;1,00\n'.repeat(5001)}`;

    expect(() => lerExtrato(bytes(grande))).toThrowError(/5000/);
  });
});
