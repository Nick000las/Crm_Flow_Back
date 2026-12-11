import { describe, expect, it } from 'vitest';

import { mapearMensagem } from '../services/entrada.service.js';
import {
  CODIGO_DA_ORIGEM_ANUNCIO,
  extrairCodigoDeOrigem,
  lerReferral,
  LIMITES_DO_REFERRAL,
  origemDaEntrada,
} from './origem-da-entrada.js';

const MS_POR_SEGUNDO = 1000;
const UM_MINUTO_EM_SEGUNDOS = 60;
const CODIGO_LONGO_DEMAIS = 41;
const TITULO_LONGO_DEMAIS = `${'x'.repeat(LIMITES_DO_REFERRAL.TITULO)}extra`;
const AGORA = new Date('2026-12-01T12:00:00Z');
const ID_NUMERICO = 12;
const TIMESTAMP = String(AGORA.getTime() / MS_POR_SEGUNDO - UM_MINUTO_EM_SEGUNDOS);

const texto = (body, extra = {}) => ({
  id: 'wamid.1',
  from: '5511999990000',
  type: 'text',
  timestamp: TIMESTAMP,
  text: { body },
  ...extra,
});

describe('extrairCodigoDeOrigem', () => {
  it('tira o marcador e devolve o código em minúsculas', () => {
    expect(extrairCodigoDeOrigem('Olá, quero saber mais [origem:Site-Botao]')).toEqual({
      texto: 'Olá, quero saber mais',
      codigo: 'site-botao',
    });
  });

  it('junta o texto dos dois lados do marcador sem espaço sobrando', () => {
    expect(extrairCodigoDeOrigem('Olá [origem:qr_loja] tudo bem?')).toEqual({
      texto: 'Olá tudo bem?',
      codigo: 'qr_loja',
    });
  });

  it('aceita espaços dentro dos colchetes', () => {
    expect(extrairCodigoDeOrigem('Oi [ origem : bio ]').codigo).toBe('bio');
  });

  it('só o marcador: o texto fica vazio (nulo)', () => {
    expect(extrairCodigoDeOrigem('[origem:site]')).toEqual({ texto: null, codigo: 'site' });
  });

  it.each([
    ['código com espaço', 'Oi [origem:meu site]'],
    ['código com símbolo', 'Oi [origem:site!]'],
    ['código vazio', 'Oi [origem:]'],
    ['código longo demais', `Oi [origem:${'a'.repeat(CODIGO_LONGO_DEMAIS)}]`],
    ['sem marcador', 'Oi, tudo bem?'],
    ['marcador aberto', 'Oi [origem:site'],
  ])('%s: ignora e deixa o texto como veio', (_nome, entrada) => {
    expect(extrairCodigoDeOrigem(entrada)).toEqual({ texto: entrada, codigo: null });
  });

  it('só o primeiro marcador vale', () => {
    const { codigo, texto: resto } = extrairCodigoDeOrigem('a [origem:um] b [origem:dois]');

    expect(codigo).toBe('um');
    expect(resto).toBe('a b [origem:dois]');
  });

  it('texto nulo passa', () => {
    expect(extrairCodigoDeOrigem(null)).toEqual({ texto: null, codigo: null });
  });
});

describe('lerReferral', () => {
  const completo = {
    source_url: 'https://fb.me/abc',
    source_id: '1203',
    source_type: 'ad',
    headline: 'Oferta de verão',
    body: 'Corpo do anúncio',
    media_type: 'image',
    ctwa_clid: 'clid-123',
    image_url: 'https://exemplo.com/img.png',
  };

  it('lê os campos úteis e ignora o resto', () => {
    expect(lerReferral(completo)).toEqual({
      sourceUrl: 'https://fb.me/abc',
      sourceId: '1203',
      sourceType: 'ad',
      headline: 'Oferta de verão',
      body: 'Corpo do anúncio',
      mediaType: 'image',
      ctwaClid: 'clid-123',
    });
  });

  it.each([undefined, null, 'texto', true, [], {}, { source_type: 'ad' }])(
    'malformado (%j) vira nulo',
    (entrada) => {
      expect(lerReferral(entrada)).toBeNull();
    },
  );

  it('descarta só o campo inválido', () => {
    expect(
      lerReferral({ ...completo, source_url: 'javascript:alert(1)', source_type: 'story' }),
    ).toMatchObject({ sourceId: '1203', headline: 'Oferta de verão' });

    expect(lerReferral({ ...completo, source_url: 'javascript:alert(1)' })).not.toHaveProperty(
      'sourceUrl',
    );

    expect(lerReferral({ ...completo, source_type: 'story' })).not.toHaveProperty('sourceType');
  });

  it('campo com tipo errado some sem derrubar o resto', () => {
    expect(lerReferral({ ...completo, headline: { x: 1 }, source_id: ID_NUMERICO })).toEqual(
      expect.objectContaining({ sourceUrl: 'https://fb.me/abc' }),
    );
  });

  it('limita o tamanho e tira caracteres de controle', () => {
    const lido = lerReferral({
      ...completo,
      headline: TITULO_LONGO_DEMAIS,
      body: 'linha\u0000 com\ncontrole',
      source_url: `https://fb.me/${'a'.repeat(LIMITES_DO_REFERRAL.URL)}`,
    });

    expect(lido?.headline).toHaveLength(LIMITES_DO_REFERRAL.TITULO);
    expect(lido?.body).toBe('linha com controle');
    expect(lido).not.toHaveProperty('sourceUrl');
  });
});

describe('origemDaEntrada', () => {
  it('sem código nem anúncio: nada', () => {
    expect(origemDaEntrada({ codigo: null, referral: null })).toBeNull();
  });

  it('código do link', () => {
    expect(origemDaEntrada({ codigo: 'bio', referral: null })).toEqual({
      tipo: 'link',
      codigo: 'bio',
      detalhe: null,
      anuncio: null,
    });
  });

  it('o anúncio vale mais que o código e traz o título como detalhe', () => {
    const referral = { sourceId: '1', headline: 'Título' };

    expect(origemDaEntrada({ codigo: 'bio', referral })).toEqual({
      tipo: 'anuncio',
      codigo: CODIGO_DA_ORIGEM_ANUNCIO,
      detalhe: 'Título',
      anuncio: referral,
    });
  });
});

describe('mapearMensagem com origem (S2-E05)', () => {
  const nomes = new Map();

  it('tira o código do texto e devolve a origem do link', () => {
    const mensagem = mapearMensagem(texto('Oi [origem:site-botao]'), nomes, AGORA);

    expect(mensagem?.conteudo).toBe('Oi');
    expect(mensagem?.origem).toMatchObject({ tipo: 'link', codigo: 'site-botao' });
  });

  it('código inválido: texto intacto e sem origem', () => {
    const mensagem = mapearMensagem(texto('Oi [origem:??]'), nomes, AGORA);

    expect(mensagem?.conteudo).toBe('Oi [origem:??]');
    expect(mensagem?.origem).toBeNull();
  });

  it('referral de anúncio vira origem Anúncio', () => {
    const mensagem = mapearMensagem(
      texto('Quero', { referral: { source_type: 'ad', source_id: '9', headline: 'Promo' } }),
      nomes,
      AGORA,
    );

    expect(mensagem?.origem).toMatchObject({
      tipo: 'anuncio',
      codigo: 'anuncio',
      detalhe: 'Promo',
    });
  });

  it('referral malformado não derruba a mensagem', () => {
    const mensagem = mapearMensagem(texto('Quero', { referral: 'lixo' }), nomes, AGORA);

    expect(mensagem?.conteudo).toBe('Quero');
    expect(mensagem?.origem).toBeNull();
  });

  it('mensagem sem referral nem código segue sem origem', () => {
    expect(mapearMensagem(texto('Oi'), nomes, AGORA)?.origem).toBeNull();
  });
});
