import { describe, expect, it } from 'vitest';

import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { LIMITES_DO_CONTEXTO as L } from './constants.js';
import {
  validarDadoFixo,
  validarInstrucoes,
  validarItemDaFaq,
  validarNomeDoAssistente,
  validarQuantidadeDaFaq,
  validarQuantidadeDeDadosFixos,
  validarQuantidadeDeFeriados,
  validarTamanhoDoContexto,
} from './limites.validacao.js';

/** @param {() => void} fn @param {string} campo */
function esperar400(fn, campo) {
  try {
    fn();
  } catch (erro) {
    expect(erro.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(erro.code).toBe(ERROR_CODES.VALIDATION_ERROR);
    expect(Object.keys(erro.fields)).toEqual([campo]);

    return;
  }

  throw new Error('deveria ter lançado');
}

const BYTES_DO_CEDILHA = 2;
const mais = (limite) => limite + 1;
const a = (n) => 'a'.repeat(n);

describe('limites do contexto', () => {
  it('FAQ: no limite passa; um a mais recusa com o campo', () => {
    expect(() =>
      validarItemDaFaq({ pergunta: a(L.FAQ_PERGUNTA), resposta: a(L.FAQ_RESPOSTA) }),
    ).not.toThrow();

    esperar400(
      () => validarItemDaFaq({ pergunta: a(mais(L.FAQ_PERGUNTA)), resposta: 'x' }),
      'pergunta',
    );

    esperar400(
      () => validarItemDaFaq({ pergunta: 'x', resposta: a(mais(L.FAQ_RESPOSTA)) }),
      'resposta',
    );

    esperar400(() => validarItemDaFaq({ pergunta: '  ', resposta: 'x' }), 'pergunta');
  });

  it('FAQ ativa: até o máximo de itens', () => {
    expect(() => validarQuantidadeDaFaq(L.FAQ_ITENS)).not.toThrow();
    esperar400(() => validarQuantidadeDaFaq(mais(L.FAQ_ITENS)), 'faq');
  });

  it('dados fixos: rótulo, valor e quantidade', () => {
    expect(() =>
      validarDadoFixo({ rotulo: a(L.DADOS_FIXOS_ROTULO), valor: a(L.DADOS_FIXOS_VALOR) }),
    ).not.toThrow();

    esperar400(
      () => validarDadoFixo({ rotulo: a(mais(L.DADOS_FIXOS_ROTULO)), valor: 'x' }),
      'rotulo',
    );

    esperar400(
      () => validarDadoFixo({ rotulo: 'x', valor: a(mais(L.DADOS_FIXOS_VALOR)) }),
      'valor',
    );

    expect(() => validarQuantidadeDeDadosFixos(L.DADOS_FIXOS_ITENS)).not.toThrow();
    esperar400(() => validarQuantidadeDeDadosFixos(mais(L.DADOS_FIXOS_ITENS)), 'dadosFixos');
  });

  it('instruções: até o máximo, e vazio apaga', () => {
    expect(() => validarInstrucoes(a(L.INSTRUCOES))).not.toThrow();
    expect(() => validarInstrucoes('')).not.toThrow();
    esperar400(() => validarInstrucoes(a(mais(L.INSTRUCOES))), 'instrucoes');
  });

  it('instruções: recusa HTML e aceita texto puro (inclusive "menor que")', () => {
    for (const html of [
      '<p>Oi</p>',
      '<b>x',
      '</div>',
      '<img src=x onerror=alert(1)>',
      '<!-- x -->',
    ]) {
      esperar400(() => validarInstrucoes(html), 'instrucoes');
    }

    expect(() =>
      validarInstrucoes('Não prometa prazo menor que 2 dias. Use a < b se precisar.'),
    ).not.toThrow();
  });

  it('nome do assistente: obrigatório e até o máximo', () => {
    expect(() => validarNomeDoAssistente(a(L.NOME_DO_ASSISTENTE))).not.toThrow();
    esperar400(() => validarNomeDoAssistente(a(mais(L.NOME_DO_ASSISTENTE))), 'nomeAssistente');
    esperar400(() => validarNomeDoAssistente(''), 'nomeAssistente');
  });

  it('feriados: até o máximo no ano', () => {
    expect(() => validarQuantidadeDeFeriados(L.FERIADOS_ITENS)).not.toThrow();
    esperar400(() => validarQuantidadeDeFeriados(mais(L.FERIADOS_ITENS)), 'feriados');
  });

  it('contexto inteiro: 48 KB em JSON, medido em bytes UTF-8', () => {
    const sobra = '{"t":""}'.length;
    const cabe = { t: a(L.CONTEXTO_BYTES - sobra) };
    // "ç" ocupa 2 bytes: metade dos caracteres já estoura
    const estoura = { t: 'ç'.repeat(L.CONTEXTO_BYTES / BYTES_DO_CEDILHA) };

    expect(() => validarTamanhoDoContexto(cabe)).not.toThrow();
    esperar400(() => validarTamanhoDoContexto(estoura), 'contexto');
  });
});
