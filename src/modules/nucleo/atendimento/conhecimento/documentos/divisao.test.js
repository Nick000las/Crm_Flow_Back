import { describe, expect, it } from 'vitest';

import { DIVISAO } from './constants.js';
import { dividirEmTrechos, estimarTokens } from './divisao.js';

const CINCO_MIL = 5_000;
const DOIS = 2;
const DOZE = 12;
const OITO = 8;
const QUATRO = 4;
const TRES = 3;

/** Parágrafo de `palavras` palavras de 4 letras (5 caracteres com o espaço, ~1,25 token cada). */
const paragrafo = (rotulo, palavras) =>
  `${rotulo}. ${Array.from({ length: palavras }, (_, indice) => `p${String(indice).padStart(TRES, '0')}`).join(' ')}.`;

const PEQUENO = 40;
const MEDIO = 120;
const GIGANTE = 2_000;

describe('dividirEmTrechos', () => {
  it('texto curto: um trecho só, posição 0, sem sobreposição', () => {
    const trechos = dividirEmTrechos([
      { texto: 'Abrimos às 9h.\n\nFechamos às 18h.', pagina: null },
    ]);

    expect(trechos).toEqual([
      {
        posicao: 0,
        texto: 'Abrimos às 9h.\n\nFechamos às 18h.',
        pagina: null,
        tokens: estimarTokens('Abrimos às 9h.\n\nFechamos às 18h.'),
      },
    ]);
  });

  it('junta parágrafos inteiros até o alvo e nunca passa do máximo', () => {
    const blocos = Array.from({ length: DOZE }, (_, indice) => ({
      texto: paragrafo(`P${indice}`, MEDIO),
      pagina: null,
    }));
    const trechos = dividirEmTrechos(blocos);

    expect(trechos.length).toBeGreaterThan(1);
    expect(trechos.map(({ posicao }) => posicao)).toEqual(trechos.map((_, indice) => indice));

    for (const trecho of trechos) {
      expect(trecho.tokens).toBeLessThanOrEqual(DIVISAO.MAXIMO_TOKENS + DOIS);
    }

    // Todo parágrafo aparece inteiro em algum trecho (não é cortado no meio).
    for (const { texto } of blocos) {
      expect(trechos.some((trecho) => trecho.texto.includes(texto))).toBe(true);
    }
  });

  it('do segundo trecho em diante, abre com o fim do anterior (sobreposição)', () => {
    const blocos = Array.from({ length: OITO }, (_, indice) => ({
      texto: `Frase ${indice} do assunto. ${paragrafo(`Corpo ${indice}`, MEDIO)}`,
      pagina: null,
    }));
    const [primeiro, segundo] = dividirEmTrechos(blocos);
    const abertura = segundo.texto.split('\n\n')[0];

    expect(primeiro.texto.endsWith(abertura)).toBe(true);
    expect(estimarTokens(abertura)).toBeLessThanOrEqual(DIVISAO.SOBREPOSICAO_TOKENS);
  });

  it('sem sobreposição quando pedida 0', () => {
    const blocos = Array.from({ length: OITO }, (_, indice) => ({
      texto: paragrafo(`P${indice}`, MEDIO),
      pagina: null,
    }));
    const trechos = dividirEmTrechos(blocos, { sobreposicao: 0 });

    expect(trechos.map(({ texto }) => texto).join('\n\n')).toBe(
      blocos.map(({ texto }) => texto).join('\n\n'),
    );
  });

  it('parágrafo gigante é quebrado por frase e palavra, sempre no teto', () => {
    const trechos = dividirEmTrechos([{ texto: paragrafo('Gigante', GIGANTE), pagina: QUATRO }]);

    expect(trechos.length).toBeGreaterThan(1);

    for (const trecho of trechos) {
      expect(trecho.tokens).toBeLessThanOrEqual(DIVISAO.MAXIMO_TOKENS + DOIS);
      expect(trecho.pagina).toBe(QUATRO);
    }
  });

  it('palavra sem espaço maior que o teto é cortada', () => {
    const trechos = dividirEmTrechos([{ texto: 'x'.repeat(CINCO_MIL), pagina: null }], {
      sobreposicao: 0,
    });

    expect(trechos.map(({ texto }) => texto).join('')).toBe('x'.repeat(CINCO_MIL));

    for (const trecho of trechos) {
      expect(trecho.tokens).toBeLessThanOrEqual(DIVISAO.MAXIMO_TOKENS);
    }
  });

  it('a página é a do primeiro parágrafo próprio do trecho', () => {
    const trechos = dividirEmTrechos([
      { texto: paragrafo('Um', PEQUENO), pagina: 1 },
      { texto: paragrafo('Dois', GIGANTE / QUATRO), pagina: DOIS },
    ]);

    expect(trechos[0].pagina).toBe(1);
    expect(trechos.at(-1)?.pagina).toBe(DOIS);
  });

  it('sem texto: nenhum trecho', () => {
    expect(dividirEmTrechos([{ texto: ' \n\n ', pagina: null }])).toEqual([]);
  });
});
