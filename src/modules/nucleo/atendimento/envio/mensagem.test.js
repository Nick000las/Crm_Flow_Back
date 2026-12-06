/**
 * @file Testes das funções puras do envio: cópia só com os campos do C9, tipo gravado, texto
 * legível e arquivos da mensagem.
 */
import { describe, expect, it } from 'vitest';

import { TIPO_INTERATIVO } from './constants.js';
import {
  arquivosDaMensagem,
  conteudoLegivel,
  normalizarMensagem,
  tipoGravado,
} from './mensagem.js';

const ARQUIVO = '00000000-0000-4000-8000-0000000000f1';

const BOTOES = {
  tipo: 'botoes',
  texto: 'Qual horário?',
  rodape: 'Responda tocando',
  botoes: [
    { id: 'manha', titulo: 'Manhã', extra: 'x' },
    { id: 'tarde', titulo: 'Tarde' },
  ],
  tenantId: 'de-fora',
};

const LISTA = {
  tipo: 'lista',
  texto: 'Escolha o serviço',
  cabecalho: 'Serviços',
  rotuloDoBotao: 'Ver opções',
  secoes: [
    {
      titulo: 'Cabelo',
      itens: [
        { id: 'corte', titulo: 'Corte', descricao: 'Masculino e feminino', preco: '50' },
        { id: 'barba', titulo: 'Barba' },
      ],
    },
    { itens: [{ id: 'outro', titulo: 'Outro' }] },
  ],
};

const MIDIA = {
  tipo: 'midia',
  midia: 'documento',
  arquivoId: ARQUIVO,
  legenda: 'Seu orçamento',
  nomeDoArquivo: 'orcamento.pdf',
  url: 'https://fora.invalid/x.pdf',
};

describe('normalizarMensagem', () => {
  it('texto: só texto, previaDeLink e respondendoA', () => {
    const mensagem = { tipo: 'texto', texto: 'Oi', respondendoA: 'wamid.1', usuarioId: 'u' };

    expect(normalizarMensagem(/** @type {any} */ (mensagem))).toEqual({
      tipo: 'texto',
      texto: 'Oi',
      respondendoA: 'wamid.1',
    });
  });

  it('botões: descarta campos fora do contrato, no topo e em cada botão', () => {
    expect(normalizarMensagem(/** @type {any} */ (BOTOES))).toEqual({
      tipo: 'botoes',
      texto: 'Qual horário?',
      rodape: 'Responda tocando',
      botoes: [
        { id: 'manha', titulo: 'Manhã' },
        { id: 'tarde', titulo: 'Tarde' },
      ],
    });
  });

  it('lista: mantém seções e itens, sem chaves vazias nem campos a mais', () => {
    expect(normalizarMensagem(/** @type {any} */ (LISTA))).toEqual({
      tipo: 'lista',
      texto: 'Escolha o serviço',
      cabecalho: 'Serviços',
      rotuloDoBotao: 'Ver opções',
      secoes: [
        {
          titulo: 'Cabelo',
          itens: [
            { id: 'corte', titulo: 'Corte', descricao: 'Masculino e feminino' },
            { id: 'barba', titulo: 'Barba' },
          ],
        },
        { itens: [{ id: 'outro', titulo: 'Outro' }] },
      ],
    });
  });

  it('mídia: só por arquivoId (a URL de fora some)', () => {
    expect(normalizarMensagem(/** @type {any} */ (MIDIA))).toEqual({
      tipo: 'midia',
      midia: 'documento',
      arquivoId: ARQUIVO,
      legenda: 'Seu orçamento',
      nomeDoArquivo: 'orcamento.pdf',
    });
  });

  it('template: componentes do contrato', () => {
    const template = {
      tipo: 'template',
      nome: 'lembrete',
      idioma: 'pt_BR',
      componentes: {
        cabecalho: { tipo: 'midia', midia: 'imagem', arquivoId: ARQUIVO, extra: 1 },
        corpo: ['Ana'],
        botoes: [{ indice: 0, valor: 'abc', x: 1 }],
      },
    };

    expect(normalizarMensagem(/** @type {any} */ (template))).toEqual({
      tipo: 'template',
      nome: 'lembrete',
      idioma: 'pt_BR',
      componentes: {
        cabecalho: { tipo: 'midia', midia: 'imagem', arquivoId: ARQUIVO },
        corpo: ['Ana'],
        botoes: [{ indice: 0, valor: 'abc' }],
      },
    });
  });
});

describe('tipo gravado, texto legível e arquivos', () => {
  it.each([
    [{ tipo: 'texto', texto: 'Oi' }, 'texto', 'Oi'],
    [BOTOES, TIPO_INTERATIVO, 'Qual horário?'],
    [LISTA, TIPO_INTERATIVO, 'Escolha o serviço'],
    [MIDIA, 'documento', 'Seu orçamento'],
    [{ tipo: 'midia', midia: 'audio', arquivoId: ARQUIVO }, 'audio', null],
    [{ tipo: 'template', nome: 'x', idioma: 'pt_BR', componentes: {} }, 'template', null],
  ])('%o → tipo %s, conteúdo %s', (mensagem, tipo, conteudo) => {
    expect(tipoGravado(/** @type {any} */ (mensagem))).toBe(tipo);
    expect(conteudoLegivel(/** @type {any} */ (mensagem))).toBe(conteudo);
  });

  it('arquivos: a mídia e o cabeçalho de mídia do template; texto não tem', () => {
    expect(arquivosDaMensagem(/** @type {any} */ (MIDIA))).toEqual([
      { midia: 'documento', arquivoId: ARQUIVO },
    ]);

    expect(
      arquivosDaMensagem(
        /** @type {any} */ ({
          tipo: 'template',
          nome: 'x',
          idioma: 'pt_BR',
          componentes: { cabecalho: { tipo: 'midia', midia: 'video', arquivoId: ARQUIVO } },
        }),
      ),
    ).toEqual([{ midia: 'video', arquivoId: ARQUIVO }]);

    expect(arquivosDaMensagem(/** @type {any} */ ({ tipo: 'texto', texto: 'Oi' }))).toEqual([]);
  });
});
