/* eslint-disable no-magic-numbers -- tamanhos de chave e status HTTP literais */
import { randomBytes } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { FORMATO_DO_TOKEN_DO_LINK } from '../constants/link-de-agendamento.js';
import {
  cifrarTokenDoLink,
  decifrarTokenDoLink,
  gerarTokenDoLink,
  hashDoTokenDoLink,
  urlDoLinkDeAgendamento,
} from './token-do-link.js';

const chave = () => randomBytes(32).toString('base64');

describe('token do link de autoagendamento (S3-B01)', () => {
  it('é aleatório, no formato aceito pela rota, e o hash tem 32 bytes', () => {
    const tokens = new Set(Array.from({ length: 50 }, gerarTokenDoLink));

    expect(tokens.size).toBe(50);

    for (const token of tokens) {
      expect(token).toMatch(FORMATO_DO_TOKEN_DO_LINK);
      expect(hashDoTokenDoLink(token)).toHaveLength(32);
    }
  });

  it('sem chave no ambiente: 503 AGENDA_LINK_UNAVAILABLE', () => {
    expect(() => cifrarTokenDoLink('x', {})).toThrow(
      expect.objectContaining({ statusCode: 503, code: 'AGENDA_LINK_UNAVAILABLE' }),
    );
  });

  it('usa a chave da agenda primeiro e ainda decifra o que foi cifrado com a do CRM', () => {
    const doCrm = { FORMS_TOKEN_KEY: chave() };
    const token = gerarTokenDoLink();
    const antigo = cifrarTokenDoLink(token, doCrm);
    const ambos = { ...doCrm, AGENDA_LINK_TOKEN_KEY: chave() };

    expect(decifrarTokenDoLink(antigo, ambos)).toBe(token);
    expect(decifrarTokenDoLink(cifrarTokenDoLink(token, ambos), ambos)).toBe(token);

    expect(() => decifrarTokenDoLink(antigo, { AGENDA_LINK_TOKEN_KEY: chave() })).toThrow(
      expect.objectContaining({ statusCode: 503 }),
    );
  });

  it('monta a URL da página com ou sem FRONTEND_URL', () => {
    expect(urlDoLinkDeAgendamento('abc', { FRONTEND_URL: 'https://app.exemplo.com/' })).toBe(
      'https://app.exemplo.com/agendar/abc',
    );

    expect(urlDoLinkDeAgendamento('abc', {})).toBe('/agendar/abc');
  });
});
