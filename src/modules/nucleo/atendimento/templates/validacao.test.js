/**
 * @file Testes da validação de templates antes da Meta e do mapeamento para o payload da Meta.
 */
/* eslint-disable no-magic-numbers -- posições {{n}} dos exemplos de texto */
import { describe, expect, it } from 'vitest';

import { montarPayloadDaMeta } from './payload-da-meta.js';
import { posicoesDasVariaveis, validarParaEnvio } from './validacao.js';

const LIMITE_CORPO = 1_024;
const LIMITE_RODAPE = 60;
const LIMITE_BOTAO = 25;
const BOTOES_DEMAIS = 11;
const DUAS_VARIAVEIS = 2;

/** @param {object} [extras] */
const modelo = (extras = {}) => ({
  nome: 'boas_vindas',
  idioma: 'pt_BR',
  categoria: 'utility',
  cabecalho: null,
  corpo: 'Olá {{1}}, seu pedido {{2}} foi confirmado. Obrigado!',
  rodape: null,
  variaveis: [
    { posicao: 1, exemplo: 'Maria' },
    { posicao: 2, exemplo: '1234' },
  ],
  botoes: [],
  ...extras,
});

/** @param {object} dados */
const campos = (dados) => validarParaEnvio(dados).map((problema) => problema.campo);

describe('validarParaEnvio', () => {
  it('aceita um template completo', () => {
    expect(validarParaEnvio(modelo())).toEqual([]);
  });

  it('lê as posições das variáveis na ordem do texto', () => {
    expect(posicoesDasVariaveis('a {{2}} b {{1}} c {{2}}')).toEqual([
      DUAS_VARIAVEIS,
      1,
      DUAS_VARIAVEIS,
    ]);
  });

  it.each(['Boas Vindas', 'boas-vindas', 'olá', ''])('recusa o nome %j', (nome) => {
    expect(campos(modelo({ nome }))).toContain('nome');
  });

  it('recusa categoria authentication e categoria desconhecida', () => {
    expect(campos(modelo({ categoria: 'authentication' }))).toEqual(['categoria']);
    expect(campos(modelo({ categoria: 'outra' }))).toEqual(['categoria']);
  });

  it('recusa idioma fora do padrão da Meta', () => {
    expect(campos(modelo({ idioma: 'pt-br' }))).toEqual(['idioma']);
  });

  it('recusa corpo vazio ou acima de 1024 caracteres', () => {
    expect(campos(modelo({ corpo: '   ', variaveis: [] }))).toEqual(['corpo']);

    expect(campos(modelo({ corpo: 'a'.repeat(LIMITE_CORPO + 1), variaveis: [] }))).toEqual([
      'corpo',
    ]);

    expect(validarParaEnvio(modelo({ corpo: 'a'.repeat(LIMITE_CORPO), variaveis: [] }))).toEqual(
      [],
    );
  });

  it('exige variáveis sequenciais a partir de {{1}}', () => {
    const pulou = modelo({
      corpo: 'Oi {{1}}, código {{3}} ok',
      variaveis: [
        { posicao: 1, exemplo: 'a' },
        { posicao: 3, exemplo: 'b' },
      ],
    });

    expect(campos(pulou)).toEqual(['corpo']);

    expect(
      campos(modelo({ corpo: 'Oi {{2}} tudo bem', variaveis: [{ posicao: 2, exemplo: 'a' }] })),
    ).toEqual(['corpo']);
  });

  it('recusa chaves fora do formato {{n}} e variável no começo ou no fim', () => {
    expect(campos(modelo({ corpo: 'Oi {{nome}} tudo', variaveis: [] }))).toEqual(['corpo']);

    expect(
      campos(modelo({ corpo: '{{1}} chegou o pedido', variaveis: [{ posicao: 1, exemplo: 'a' }] })),
    ).toEqual(['corpo']);

    expect(
      campos(modelo({ corpo: 'Pedido de {{1}}', variaveis: [{ posicao: 1, exemplo: 'a' }] })),
    ).toEqual(['corpo']);
  });

  it('exige exemplo para cada variável e recusa exemplo sobrando, repetido ou com quebra de linha', () => {
    expect(campos(modelo({ variaveis: [{ posicao: 1, exemplo: 'Maria' }] }))).toEqual([
      'variaveis',
    ]);

    expect(
      campos(
        modelo({
          variaveis: [
            { posicao: 1, exemplo: 'Maria' },
            { posicao: 2, exemplo: 'a\nb' },
          ],
        }),
      ),
    ).toEqual(['variaveis']);

    expect(
      campos(modelo({ variaveis: [...modelo().variaveis, { posicao: 3, exemplo: 'x' }] })),
    ).toEqual(['variaveis']);

    expect(
      campos(modelo({ variaveis: [...modelo().variaveis, { posicao: 1, exemplo: 'x' }] })),
    ).toEqual(['variaveis']);
  });

  it('cabeçalho e rodapé: limite de 60 e sem variável', () => {
    expect(campos(modelo({ rodape: 'a'.repeat(LIMITE_RODAPE + 1) }))).toEqual(['rodape']);
    expect(campos(modelo({ cabecalho: 'Oi {{1}}' }))).toEqual(['cabecalho']);
    expect(validarParaEnvio(modelo({ cabecalho: 'Promoção', rodape: 'Equipe' }))).toEqual([]);
  });

  describe('botões', () => {
    const resposta = (texto) => ({ tipo: 'resposta_rapida', texto });
    const link = (extras = {}) => ({
      tipo: 'url',
      texto: 'Ver',
      url: 'https://exemplo.com.br/a',
      ...extras,
    });
    const telefone = { tipo: 'telefone', texto: 'Ligar', telefone: '+5511999990000' };

    it('aceita resposta rápida, link e telefone no formato certo', () => {
      expect(
        validarParaEnvio(modelo({ botoes: [resposta('Sim'), resposta('Não'), link(), telefone] })),
      ).toEqual([]);
    });

    it('recusa mais de 10 botões, 2 links ou 1 telefone', () => {
      const muitos = Array.from({ length: BOTOES_DEMAIS }, (_, i) => resposta(`B${i}`));

      expect(campos(modelo({ botoes: muitos }))).toEqual(['botoes']);
      expect(campos(modelo({ botoes: [link(), link(), link()] }))).toEqual(['botoes']);
      expect(campos(modelo({ botoes: [telefone, telefone] }))).toEqual(['botoes']);
    });

    it('recusa texto longo ou vazio no botão', () => {
      expect(campos(modelo({ botoes: [resposta('a'.repeat(LIMITE_BOTAO + 1))] }))).toEqual([
        'botoes.0',
      ]);

      expect(campos(modelo({ botoes: [resposta(' ')] }))).toEqual(['botoes.0']);
    });

    it('respostas rápidas precisam ficar juntas', () => {
      expect(campos(modelo({ botoes: [resposta('A'), link(), resposta('B')] }))).toEqual([
        'botoes',
      ]);

      expect(validarParaEnvio(modelo({ botoes: [link(), resposta('A'), resposta('B')] }))).toEqual(
        [],
      );
    });

    it('link: https, válido; dinâmico ({{1}} no fim) exige exemplo https', () => {
      expect(campos(modelo({ botoes: [link({ url: 'http://exemplo.com' })] }))).toEqual([
        'botoes.0',
      ]);

      expect(campos(modelo({ botoes: [link({ url: 'https://' })] }))).toEqual(['botoes.0']);

      expect(campos(modelo({ botoes: [link({ url: 'https://a.com/{{1}}' })] }))).toEqual([
        'botoes.0',
      ]);

      expect(
        validarParaEnvio(
          modelo({ botoes: [link({ url: 'https://a.com/{{1}}', exemplo: 'https://a.com/x' })] }),
        ),
      ).toEqual([]);
    });

    it('telefone precisa de + e DDI', () => {
      expect(campos(modelo({ botoes: [{ ...telefone, telefone: '11999990000' }] }))).toEqual([
        'botoes.0',
      ]);
    });
  });
});

describe('montarPayloadDaMeta', () => {
  it('monta nome, idioma, categoria, corpo com exemplos, rodapé e botões', () => {
    const payload = montarPayloadDaMeta(
      modelo({
        categoria: 'marketing',
        cabecalho: 'Promoção',
        rodape: 'Equipe',
        botoes: [
          { tipo: 'resposta_rapida', texto: 'Sim' },
          { tipo: 'url', texto: 'Ver', url: 'https://a.com/{{1}}', exemplo: 'https://a.com/x' },
          { tipo: 'telefone', texto: 'Ligar', telefone: '+5511999990000' },
        ],
      }),
    );

    expect(payload).toEqual({
      name: 'boas_vindas',
      language: 'pt_BR',
      category: 'MARKETING',
      components: [
        { type: 'HEADER', format: 'TEXT', text: 'Promoção' },
        {
          type: 'BODY',
          text: 'Olá {{1}}, seu pedido {{2}} foi confirmado. Obrigado!',
          example: { body_text: [['Maria', '1234']] },
        },
        { type: 'FOOTER', text: 'Equipe' },
        {
          type: 'BUTTONS',
          buttons: [
            { type: 'QUICK_REPLY', text: 'Sim' },
            { type: 'URL', text: 'Ver', url: 'https://a.com/{{1}}', example: ['https://a.com/x'] },
            { type: 'PHONE_NUMBER', text: 'Ligar', phone_number: '+5511999990000' },
          ],
        },
      ],
    });
  });

  it('sem variável não manda example; sem botões não manda BUTTONS; ordena os exemplos pela posição', () => {
    const simples = montarPayloadDaMeta(
      modelo({ corpo: 'Seu pedido saiu para entrega.', variaveis: [] }),
    );

    expect(simples.components).toEqual([{ type: 'BODY', text: 'Seu pedido saiu para entrega.' }]);

    const fora = montarPayloadDaMeta(
      modelo({
        corpo: 'Oi {{2}} e {{1}} fim',
        variaveis: [
          { posicao: 2, exemplo: 'dois' },
          { posicao: 1, exemplo: 'um' },
        ],
      }),
    );

    expect(fora.components[0].example).toEqual({ body_text: [['um', 'dois']] });
  });
});
