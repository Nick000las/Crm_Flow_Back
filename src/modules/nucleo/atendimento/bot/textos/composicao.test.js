import { describe, expect, it } from 'vitest';

import { LIMITES_DA_RODADA } from '../constants.js';
import { juntarPartes, promessaDeRetorno, semApresentacaoRepetida } from './composicao.js';
import { PROMESSA_SEM_DATA } from './constants.js';

describe('promessaDeRetorno (S1-D06)', () => {
  it('diz o dia, a data e a hora no fuso da empresa', () => {
    // 2027-01-11T13:00Z = segunda-feira, 09:00 em Manaus (UTC-4).
    expect(promessaDeRetorno('2027-01-11T13:00:00.000Z', 'America/Manaus')).toBe(
      'Nossa equipe volta a atender na segunda-feira, 11/01, às 09:00.',
    );
  });

  it('sem próxima abertura, promete sem data', () => {
    expect(promessaDeRetorno(null, 'America/Manaus')).toBe(PROMESSA_SEM_DATA);
  });
});

describe('semApresentacaoRepetida', () => {
  const avisoDoAssistente = 'Sou Ana, assistente virtual da Loja.';
  const resposta = `${avisoDoAssistente}\nAbrimos às 9h.`;

  it('tira o aviso quando as boas-vindas já se apresentam', () => {
    const boasVindas = 'Olá! Sou a assistente virtual da Loja.';

    expect(semApresentacaoRepetida(resposta, { boasVindas, avisoDoAssistente })).toBe(
      'Abrimos às 9h.',
    );
  });

  it('mantém o aviso quando as boas-vindas não se apresentam (RESP-03)', () => {
    expect(semApresentacaoRepetida(resposta, { boasVindas: 'Olá!', avisoDoAssistente })).toBe(
      resposta,
    );
  });
});

describe('juntarPartes', () => {
  it('junta só o que existe', () => {
    expect(juntarPartes({ inicio: 'Oi', corpo: 'Corpo', fim: null })).toBe('Oi\n\nCorpo');
  });

  it('acima do limite do WhatsApp, devolve null', () => {
    const corpo = 'a'.repeat(LIMITES_DA_RODADA.RESPOSTA_MAX);

    expect(juntarPartes({ inicio: 'Oi', corpo })).toBeNull();
  });
});
