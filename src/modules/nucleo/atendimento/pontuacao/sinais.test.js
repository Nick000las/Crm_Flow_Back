import { describe, expect, it } from 'vitest';

import { MS_POR_MINUTO } from './constants.js';
import {
  preenchimentoDosCampos,
  respondeuRapido,
  sinaisDasMensagens,
  termosComerciais,
} from './sinais.js';
import { ESPERAS } from './testes/constants.js';

const BASE = new Date('2026-03-10T12:00:00.000Z').getTime();
const DUAS_MENSAGENS = 2;
const TRES_MENSAGENS = 3;
const UM_DE_DOIS = 1;
const DOIS_DE_DOIS = 2;
const ZERO = 0;

/** @param {[string, number, string?]} linha  direção, minuto e texto */
const mensagens = (linhas) =>
  linhas.map(([direcao, minuto, texto = 'oi']) => ({
    direcao,
    texto,
    em: new Date(BASE + minuto * MS_POR_MINUTO),
  }));

describe('termos comerciais no texto do cliente (sem IA)', () => {
  it.each([
    ['Quanto custa o plano?', 'perguntouPreco'],
    ['qual o valor da consulta', 'perguntouPreco'],
    ['Qual é o preço?', 'perguntouPreco'],
    ['Pode me mandar um orçamento?', 'pediuOrcamento'],
    ['queria uma cotação', 'pediuOrcamento'],
    ['Quero agendar para sexta', 'pediuAgendamento'],
    ['tem horário amanhã?', 'pediuAgendamento'],
    ['Achei caro, vou pensar', 'objecao'],
    ['o concorrente está mais barato', 'objecao'],
  ])('"%s" marca %s', (texto, sinal) => {
    expect(termosComerciais(texto)[sinal]).toBe(true);
  });

  it.each(['Bom dia', 'obrigado!', 'meu nome é Ana', 'estou com dor de cabeça', 'sou católico'])(
    '"%s" não marca nada (e dado sensível não é sinal)',
    (texto) => {
      expect(Object.values(termosComerciais(texto)).some(Boolean)).toBe(false);
    },
  );

  it('sem acento e em maiúsculas também vale', () => {
    expect(termosComerciais('ORCAMENTO POR FAVOR').pediuOrcamento).toBe(true);
  });
});

describe('o cliente responde rápido?', () => {
  it('mediana até 10 minutos, com ao menos 2 respostas', () => {
    expect(respondeuRapido(mensagens(ESPERAS.RAPIDO))).toBe(true);
    expect(respondeuRapido(mensagens(ESPERAS.LENTO))).toBe(false);
  });

  it('com menos de 2 respostas, não se sabe', () => {
    expect(respondeuRapido(mensagens(ESPERAS.UMA_SO))).toBeNull();
    expect(respondeuRapido([])).toBeNull();
  });

  it('mensagens seguidas do cliente contam a primeira resposta só', () => {
    expect(respondeuRapido(mensagens(ESPERAS.SEGUIDAS))).toBe(true);
  });
});

describe('sinais das mensagens', () => {
  it('conta só o cliente, acha a última resposta e some com o texto', () => {
    const resultado = sinaisDasMensagens(mensagens(ESPERAS.MENSAGENS_DA_CONVERSA));

    expect(resultado).toMatchObject({
      perguntouPreco: true,
      pediuOrcamento: true,
      pediuAgendamento: false,
      mensagensDoCliente: DUAS_MENSAGENS,
      ultimaRespostaDoClienteEm: new Date(BASE + DUAS_MENSAGENS * MS_POR_MINUTO).toISOString(),
    });

    expect(JSON.stringify(resultado)).not.toMatch(/Olá|custa\?/);
    expect(TRES_MENSAGENS).toBeGreaterThan(DUAS_MENSAGENS);
  });

  it('o texto da empresa não marca sinal do cliente', () => {
    expect(sinaisDasMensagens(mensagens(ESPERAS.SO_DA_EMPRESA))).toMatchObject({
      perguntouPreco: false,
      pediuOrcamento: false,
      mensagensDoCliente: ZERO,
    });
  });

  it('sem mensagens', () => {
    expect(sinaisDasMensagens([])).toMatchObject({
      mensagensDoCliente: ZERO,
      ultimaRespostaDoClienteEm: null,
      respondeuRapido: null,
    });
  });
});

describe('preenchimento dos campos coletáveis', () => {
  const coletaveis = [
    { chave: 'nome' },
    { chave: 'cidade' },
    { chave: 'interesse' },
    { chave: 'condicaoDeSaude', sensivel: true },
  ];

  it('conta os relevantes, sem o nome e sem os sensíveis', () => {
    expect(preenchimentoDosCampos(coletaveis, { nome: 'Ana', cidade: 'Recife' })).toEqual({
      preenchidos: UM_DE_DOIS,
      total: DOIS_DE_DOIS,
    });

    expect(
      preenchimentoDosCampos(coletaveis, {
        cidade: 'Recife',
        interesse: ['a'],
        condicaoDeSaude: 'x',
      }),
    ).toEqual({ preenchidos: DOIS_DE_DOIS, total: DOIS_DE_DOIS });
  });

  it('vazio, nulo e lista vazia não contam; sem campos coletáveis, nulo', () => {
    expect(preenchimentoDosCampos(coletaveis, { cidade: '', interesse: [] })).toEqual({
      preenchidos: ZERO,
      total: DOIS_DE_DOIS,
    });

    expect(preenchimentoDosCampos([{ chave: 'nome' }], {})).toBeNull();
    expect(preenchimentoDosCampos([], {})).toBeNull();
  });
});
