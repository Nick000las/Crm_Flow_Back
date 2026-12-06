import { describe, expect, it } from 'vitest';

import { TETO_POR_ARQUIVO_BYTES, TIPOS_ACEITOS } from '#core/armazenamento/constants.js';

import {
  CAPACIDADES_DO_WHATSAPP,
  CODIGOS_DO_CANAL,
  LIMITES_DO_WHATSAPP,
  TETO_DO_ARMAZENAMENTO_BYTES,
} from './constants.js';
import { ErroDoCanal, erroDoCanal } from './erro-do-canal.js';
import { conferirArquivoDaMidia, validarMensagem } from './mensagem-de-saida.js';

const CANAL = { capacidades: CAPACIDADES_DO_WHATSAPP, limites: LIMITES_DO_WHATSAPP };
const ARQUIVO = '00000000-0000-4000-8000-0000000000f1';
const KB = 1024;
const MB = KB * KB;
const ESPERA_MS = 1_000;
const CINCO = 5;
const SEIS = 6;
const TAMANHO_PEQUENO = 10;
const {
  botoesMax,
  itensListaMax,
  textoMax,
  tituloBotaoMax,
  tituloItemMax,
  indiceBotaoTemplateMax,
} = LIMITES_DO_WHATSAPP;
const LIMITE_DA_IMAGEM = LIMITES_DO_WHATSAPP.midiaMaxBytes.imagem;

/** @param {unknown} mensagem @param {object} [canal] */
function erroDe(mensagem, canal = CANAL) {
  try {
    validarMensagem(mensagem, /** @type {any} */ (canal));
  } catch (erro) {
    return erro;
  }

  return null;
}

/** @param {number} quantidade */
const botoes = (quantidade) =>
  Array.from({ length: quantidade }, (_, i) => ({ id: `b${i}`, titulo: `Opção ${i}` }));

/** @param {number} quantidade */
const itens = (quantidade, prefixo = 'i') =>
  Array.from({ length: quantidade }, (_, i) => ({ id: `${prefixo}${i}`, titulo: `Item ${i}` }));

describe('ErroDoCanal', () => {
  it('cada código da lista fechada sai com a classe da tabela', () => {
    for (const [codigo, classe] of Object.entries(CODIGOS_DO_CANAL)) {
      const erro = erroDoCanal(/** @type {any} */ (codigo));

      expect(erro).toBeInstanceOf(ErroDoCanal);
      expect(erro.codigo).toBe(codigo);
      expect(erro.classe).toBe(classe);
    }
  });

  it('lista fechada tem os 17 códigos do contrato', () => {
    expect(Object.keys(CODIGOS_DO_CANAL).sort()).toEqual(
      [
        'rede',
        'indisponivel',
        'limite_taxa',
        'token_invalido',
        'conta_restrita',
        'canal_inativo',
        'canal_nao_encontrado',
        'canal_nao_suportado',
        'fora_da_janela',
        'destinatario_invalido',
        'marketing_recusado',
        'limite_da_meta',
        'template_invalido',
        'midia_invalida',
        'mensagem_invalida',
        'nao_suportado',
        'resultado_incerto',
      ].sort(),
    );
  });

  it('recusa código fora da lista e classe diferente da tabela', () => {
    expect(() => new ErroDoCanal({ codigo: /** @type {any} */ ('outro') })).toThrow(TypeError);
    expect(() => new ErroDoCanal({ codigo: 'rede', classe: 'definitivo' })).toThrow(TypeError);
  });

  it('resultado_incerto é definitivo (gravado pela fila)', () => {
    const erro = new ErroDoCanal({ codigo: 'resultado_incerto', classe: 'definitivo' });

    expect(erro.classe).toBe('definitivo');
  });

  it('leva só códigos, campo e espera', () => {
    const erro = new ErroDoCanal({
      codigo: 'limite_taxa',
      codigoExterno: 'meta:130429',
      tentarAposMs: ESPERA_MS,
    });

    expect(erro.message).toBe('Canal: limite_taxa (meta:130429)');
    expect(erro.tentarAposMs).toBe(ESPERA_MS);
    expect(erroDoCanal('mensagem_invalida', { campo: 'botoes' }).campo).toBe('botoes');
  });
});

describe('validarMensagem: aceita cada tipo bem formado', () => {
  it.each([
    ['texto', { tipo: 'texto', texto: 'Olá', previaDeLink: true, respondendoA: 'wamid.1' }],
    [
      'botões',
      {
        tipo: 'botoes',
        texto: 'Escolha',
        cabecalho: 'Topo',
        rodape: 'Pé',
        botoes: botoes(botoesMax),
      },
    ],
    [
      'lista',
      {
        tipo: 'lista',
        texto: 'Escolha',
        rotuloDoBotao: 'Ver opções',
        secoes: [
          { titulo: 'A', itens: itens(CINCO, 'a') },
          { titulo: 'B', itens: itens(CINCO, 'b') },
        ],
      },
    ],
    ['imagem', { tipo: 'midia', midia: 'imagem', arquivoId: ARQUIVO, legenda: 'Foto' }],
    [
      'documento',
      { tipo: 'midia', midia: 'documento', arquivoId: ARQUIVO, nomeDoArquivo: 'a.pdf' },
    ],
    ['áudio', { tipo: 'midia', midia: 'audio', arquivoId: ARQUIVO }],
    [
      'template',
      {
        tipo: 'template',
        nome: 'boas_vindas',
        idioma: 'pt_BR',
        componentes: {
          cabecalho: { tipo: 'midia', midia: 'imagem', arquivoId: ARQUIVO },
          corpo: ['Ana', '10/12'],
          botoes: [{ indice: 0, valor: 'abc' }],
        },
      },
    ],
  ])('%s', (_, mensagem) => {
    expect(erroDe(mensagem)).toBeNull();
  });
});

describe('validarMensagem: recusa sem rede (teste de aceite 3)', () => {
  it('4 botões', () => {
    const erro = erroDe({ tipo: 'botoes', texto: 'x', botoes: botoes(botoesMax + 1) });

    expect(erro).toMatchObject({ codigo: 'mensagem_invalida', campo: 'botoes' });
  });

  it('título de botão acima de 20', () => {
    const erro = erroDe({
      tipo: 'botoes',
      texto: 'x',
      botoes: [{ id: 'a', titulo: 'x'.repeat(tituloBotaoMax + 1) }],
    });

    expect(erro).toMatchObject({ codigo: 'mensagem_invalida', campo: 'botoes.0.titulo' });
  });

  it('11 itens de lista no total', () => {
    const erro = erroDe({
      tipo: 'lista',
      texto: 'x',
      rotuloDoBotao: 'Ver',
      secoes: [
        { titulo: 'A', itens: itens(SEIS, 'a') },
        { titulo: 'B', itens: itens(itensListaMax - SEIS + 1, 'b') },
      ],
    });

    expect(erro).toMatchObject({ codigo: 'mensagem_invalida', campo: 'secoes.itens' });
  });

  it('MIME fora da lista do canal', () => {
    expect(() =>
      conferirArquivoDaMidia(
        'imagem',
        { mime: 'image/webp', tamanho: TAMANHO_PEQUENO },
        LIMITES_DO_WHATSAPP,
      ),
    ).toThrow(expect.objectContaining({ codigo: 'midia_invalida', campo: 'mime' }));
  });

  it('tipo fora das capacidades → nao_suportado', () => {
    const semBotoes = { ...CANAL, capacidades: { ...CAPACIDADES_DO_WHATSAPP, botoes: false } };
    const erro = erroDe({ tipo: 'botoes', texto: 'x', botoes: botoes(1) }, semBotoes);

    expect(erro).toMatchObject({ codigo: 'nao_suportado', classe: 'definitivo' });
  });

  it.each([
    ['sem objeto', null, 'mensagem'],
    ['tipo desconhecido', { tipo: 'localizacao' }, 'tipo'],
    ['texto vazio', { tipo: 'texto', texto: '   ' }, 'texto'],
    ['texto acima de 4096', { tipo: 'texto', texto: 'x'.repeat(textoMax + 1) }, 'texto'],
    [
      'ids de botão repetidos',
      {
        tipo: 'botoes',
        texto: 'x',
        botoes: [
          { id: 'a', titulo: '1' },
          { id: 'a', titulo: '2' },
        ],
      },
      'botoes',
    ],
    [
      'várias seções sem título',
      {
        tipo: 'lista',
        texto: 'x',
        rotuloDoBotao: 'V',
        secoes: [{ itens: itens(1) }, { itens: itens(1, 'b') }],
      },
      'secoes.0.titulo',
    ],
    [
      'título de item acima de 24',
      {
        tipo: 'lista',
        texto: 'x',
        rotuloDoBotao: 'V',
        secoes: [{ itens: [{ id: 'a', titulo: 'x'.repeat(tituloItemMax + 1) }] }],
      },
      'secoes.0.itens.0.titulo',
    ],
    [
      'legenda em áudio',
      { tipo: 'midia', midia: 'audio', arquivoId: ARQUIVO, legenda: 'x' },
      'legenda',
    ],
    [
      'nome de arquivo fora de documento',
      { tipo: 'midia', midia: 'imagem', arquivoId: ARQUIVO, nomeDoArquivo: 'a.jpg' },
      'nomeDoArquivo',
    ],
    ['mídia desconhecida', { tipo: 'midia', midia: 'figurinha', arquivoId: ARQUIVO }, 'midia'],
    [
      'cabeçalho de template em áudio',
      {
        tipo: 'template',
        nome: 't',
        idioma: 'pt_BR',
        componentes: { cabecalho: { tipo: 'midia', midia: 'audio', arquivoId: ARQUIVO } },
      },
      'componentes.cabecalho',
    ],
    [
      'botão de template com índice inválido',
      {
        tipo: 'template',
        nome: 't',
        idioma: 'pt_BR',
        componentes: { botoes: [{ indice: indiceBotaoTemplateMax + 1, valor: 'x' }] },
      },
      'componentes.botoes.0',
    ],
    ['respondendoA vazio', { tipo: 'texto', texto: 'x', respondendoA: '' }, 'respondendoA'],
  ])('%s', (_, mensagem, campo) => {
    expect(erroDe(mensagem)).toMatchObject({ codigo: 'mensagem_invalida', campo });
  });
});

describe('conferirArquivoDaMidia', () => {
  it('aceita dentro dos limites', () => {
    expect(() =>
      conferirArquivoDaMidia('imagem', { mime: 'image/png', tamanho: MB }, LIMITES_DO_WHATSAPP),
    ).not.toThrow();
  });

  it('recusa imagem acima de 5 MB', () => {
    expect(() =>
      conferirArquivoDaMidia(
        'imagem',
        { mime: 'image/jpeg', tamanho: LIMITE_DA_IMAGEM + 1 },
        LIMITES_DO_WHATSAPP,
      ),
    ).toThrow(expect.objectContaining({ codigo: 'midia_invalida', campo: 'tamanho' }));
  });
});

describe('limites do WhatsApp batem com o armazenamento (C5)', () => {
  it('o teto repetido é o do core', () => {
    expect(TETO_DO_ARMAZENAMENTO_BYTES).toBe(TETO_POR_ARQUIVO_BYTES);
  });

  it('todo MIME de saída é aceito pelo C5', () => {
    const mimes = Object.values(LIMITES_DO_WHATSAPP.mimesSaida).flat();

    for (const mime of mimes) {
      expect(Object.hasOwn(TIPOS_ACEITOS, mime)).toBe(true);
    }
  });

  it('nenhum teto de mídia passa do C5', () => {
    for (const teto of Object.values(LIMITES_DO_WHATSAPP.midiaMaxBytes)) {
      expect(teto).toBeLessThanOrEqual(TETO_POR_ARQUIVO_BYTES);
    }
  });
});
