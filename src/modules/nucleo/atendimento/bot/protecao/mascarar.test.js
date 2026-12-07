import { describe, expect, it } from 'vitest';

import {
  cnpjValido,
  cpfValido,
  documentosDoTexto,
  luhnValido,
  mascararDadosSensiveis,
} from './mascarar.js';

// Números fictícios que passam no dígito verificador / Luhn.
const CPF = '529.982.247-25';
const CPF_SEM_PONTOS = '52998224725';
const CPF_ERRADO = '529.982.247-26';
const CNPJ = '11.222.333/0001-81';
const CNPJ_ERRADO = '11.222.333/0001-82';
const CARTAO = '4111 1111 1111 1111';
const CARTAO_COM_HIFEN = '5555-5555-5555-4444';
const CARTAO_SEM_LUHN = '4111 1111 1111 1112';

describe('dígitos verificadores', () => {
  it('CPF, CNPJ e Luhn', () => {
    expect(cpfValido(CPF_SEM_PONTOS)).toBe(true);
    expect(cpfValido('52998224726')).toBe(false);
    expect(cpfValido('11111111111')).toBe(false);
    expect(cnpjValido('11222333000181')).toBe(true);
    expect(cnpjValido('11222333000182')).toBe(false);
    expect(luhnValido('4111111111111111')).toBe(true);
    expect(luhnValido('4111111111111112')).toBe(false);
    expect(luhnValido('0000000000000')).toBe(false);
  });
});

describe('mascararDadosSensiveis', () => {
  it.each([
    [`meu cpf é ${CPF}`, 'meu cpf é [CPF]'],
    [`cpf ${CPF_SEM_PONTOS} ok`, 'cpf [CPF] ok'],
    [`CNPJ ${CNPJ}`, 'CNPJ [CNPJ]'],
    [`cartão ${CARTAO} validade 10/29`, 'cartão [cartão] validade 10/29'],
    [`pago com ${CARTAO_COM_HIFEN}`, 'pago com [cartão]'],
    ['minha senha é banana123', 'minha senha é [senha]'],
    ['senha: abacaxi', 'senha: [senha]'],
    ['a senha 4321 do app', 'a senha [senha] do app'],
    ['PIN=9876', 'PIN=[senha]'],
    ['o cvv 123', 'o cvv [senha]'],
    ['código de segurança: 999', 'código de segurança: [senha]'],
    ['RG 12.345.678-9', 'RG [RG]'],
    ['meu R.G.: 1234567', 'meu R.G.: [RG]'],
    ['identidade nº 98765432X', 'identidade nº [RG]'],
  ])('%s', (entrada, esperado) => {
    expect(mascararDadosSensiveis(entrada)).toBe(esperado);
  });

  it.each([
    [`número sem dígito certo ${CPF_ERRADO}`],
    [`CNPJ errado ${CNPJ_ERRADO}`],
    [`cartão inválido ${CARTAO_SEM_LUHN}`],
    ['esqueci a senha do app'],
    ['meu telefone é 11 98765-4321'],
    ['o pedido 123456 chegou dia 10/12/2026'],
    ['RG é um documento'],
    ['Quanto custa? R$ 1.234,56'],
  ])('não mascara: %s', (texto) => {
    expect(mascararDadosSensiveis(texto)).toBe(texto);
  });

  it('libera os documentos permitidos (da própria empresa)', () => {
    const permitidos = documentosDoTexto(`Nosso CNPJ: ${CNPJ}`);

    expect(mascararDadosSensiveis(`CNPJ ${CNPJ} e CPF ${CPF}`, { permitidos })).toBe(
      `CNPJ ${CNPJ} e CPF [CPF]`,
    );
  });

  it('`senhas: false` mantém o texto do rótulo de senha', () => {
    expect(mascararDadosSensiveis('senha: acesse o site', { senhas: false })).toBe(
      'senha: acesse o site',
    );
  });

  it('vazio e não texto voltam como vieram', () => {
    expect(mascararDadosSensiveis('')).toBe('');
    expect(mascararDadosSensiveis(null)).toBeNull();
  });
});
